import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import type { DatabaseClient } from '../security/database.ts'
import { securityProof } from '../security/database-proof.ts'
import { publicationEnvironment } from '../publication/store.ts'
import { fetchFile, fetchObject, headObject, removeObject, storage, storeFile } from './storage.ts'
import { hashFile } from './processing.ts'

export type ObjectProof = { chave: string; sha256: string; tamanho: number }
type ObjectIdentity = {
  id: string; ambiente: string; destino: string; bucket: string; chave: string; versao_fisica: string
  sha256: string; tamanho: number; mime: string; incidente: boolean
}

export class ObjectIntegrityError extends Error {
  readonly missing: boolean

  constructor(missing = false) {
    super('Identidade física da mídia indisponível ou incompatível.')
    this.missing = missing
  }
}

export async function mediaIdentity(client: DatabaseClient, key: string) {
  const { rows: [object] } = await client.query<ObjectIdentity>(`
    SELECT o.*, i.objeto_id IS NOT NULL AS incidente FROM midias_objetos_vinculos v
    JOIN midias_objetos o ON o.id=v.objeto_id
    LEFT JOIN midias_objetos_incidentes i ON i.objeto_id=o.id WHERE v.chave_logica=$1
  `, [key])
  return object
}

export async function checkPhysical(object: ObjectIdentity, proof?: ObjectProof) {
  const { bucket, destination } = storage()
  if (object.incidente || object.bucket !== bucket || object.destino !== destination ||
      object.ambiente !== publicationEnvironment() ||
      (proof && (object.sha256 !== proof.sha256 || object.tamanho !== proof.tamanho))) {
    throw new ObjectIntegrityError()
  }
  const head = await headObject(object.chave).catch((error: unknown) => {
    const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
    if (status === 404 || status === 405) throw new ObjectIntegrityError(true)
    throw error
  })
  if (head.VersionId !== object.versao_fisica || head.DeleteMarker ||
      head.ContentLength !== object.tamanho || head.ContentType !== object.mime) throw new ObjectIntegrityError()
}

export async function checkMediaObject(client: DatabaseClient, proof: ObjectProof) {
  const object = await mediaIdentity(client, proof.chave)
  if (object) await checkPhysical(object, proof)
  return Boolean(object)
}

export async function fetchMediaObject(client: DatabaseClient, key: string, range?: string, proof?: ObjectProof) {
  const object = await mediaIdentity(client, key)
  if (!object) return fetchObject(key, range)
  await checkPhysical(object, proof)
  const result = await fetchObject(object.chave, range, object.versao_fisica).catch((error: unknown) => {
    const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
    if (status === 404 || status === 405) throw new ObjectIntegrityError(true)
    throw error
  })
  if (result.VersionId !== object.versao_fisica || result.DeleteMarker) {
    await result.Body?.transformToWebStream().cancel()
    throw new ObjectIntegrityError()
  }
  return result
}

export function fetchMediaFile(client: DatabaseClient, key: string, path: string, maximum: number, proof?: ObjectProof) {
  return fetchFile(key, path, maximum, fetchMediaObject(client, key, undefined, proof))
}

async function verifyCandidate(object: ObjectIdentity) {
  await checkPhysical(object)
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-objeto-'))
  try {
    const path = join(dir, 'objeto')
    const stored = await fetchObject(object.chave, undefined, object.versao_fisica)
    if (stored.VersionId !== object.versao_fisica || stored.DeleteMarker || stored.ContentLength !== object.tamanho) {
      await stored.Body?.transformToWebStream().cancel()
      throw new ObjectIntegrityError()
    }
    await fetchFile(object.chave, path, object.tamanho, Promise.resolve(stored))
    if (await hashFile(path) !== object.sha256) throw new ObjectIntegrityError()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function verifyMediaIdentity(client: DatabaseClient, proof: ObjectProof) {
  const object = await mediaIdentity(client, proof.chave)
  if (!object || object.sha256 !== proof.sha256 || object.tamanho !== proof.tamanho) throw new ObjectIntegrityError()
  await verifyCandidate(object)
  return object.id
}

export async function physicalProof(client: DatabaseClient, operation: 'objeto_midia' | 'arquivo_midia' | 'reaproveitar_midia' | 'incidente_midia',
  actor: number, ...args: unknown[]) {
  const { rows: [tx] } = await client.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id')
  return securityProof([operation, tx.id, actor, ...args])
}

export async function recordObjectIncident(client: DatabaseClient, objectID: string) {
  await client.query('SELECT public.poc_incidente_objeto_midia($1,$2)',
    await physicalProof(client, 'incidente_midia', 0, objectID))
}

export async function retainedMediaKey(client: DatabaseClient, key: string) {
  const result = await client.query(`SELECT 1 FROM midias_versoes v WHERE
    v.arquivos->'origem'->>'chave' = $1 OR v.arquivos->'otimizado'->>'chave' = $1
    OR v.arquivos->'miniatura'->>'chave' = $1 OR v.arquivos->'poster'->>'chave' = $1
    UNION ALL SELECT 1 FROM midias_objetos WHERE chave=$1
    UNION ALL SELECT 1 FROM midias_objetos_vinculos WHERE chave_logica=$1
    UNION ALL SELECT 1 FROM midias WHERE $1 IN (origem,otimizado,miniatura,poster) LIMIT 1`, [key])
  return Boolean(result.rowCount)
}

export async function storeMediaFile(client: DatabaseClient, input: {
  id: number; scope: number | null; actor: number; proof: ObjectProof; file?: string; mime: string;
  recipe: string; operation: 'envio' | 'processar' | 'reconciliar'; observedVersion?: string
}) {
  const { id, scope, actor, proof, file, mime, recipe, operation, observedVersion } = input
  const { bucket, destination } = storage()
  const environment = publicationEnvironment()
  const digest = proof.sha256
  const key = observedVersion ? proof.chave : `${proof.chave}/${randomUUID()}`
  let staged: string | undefined
  let committing = false
  let storageAttempted = false
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  try {
    const namespace = [environment, destination, bucket, scope, recipe, digest, proof.tamanho, mime]
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 502053))', [JSON.stringify(namespace)])
    const compatible = operation === 'reconciliar' ? [] : (await client.query<ObjectIdentity>(`
      SELECT o.*, false AS incidente FROM midias_objetos o
      WHERE o.ambiente=$1 AND o.destino=$2 AND o.bucket=$3 AND o.regional_id IS NOT DISTINCT FROM $4::integer
        AND o.receita=$5 AND o.sha256=$6 AND o.tamanho=$7 AND o.mime=$8
        AND NOT EXISTS (SELECT FROM midias_objetos_incidentes i WHERE i.objeto_id=o.id)
      ORDER BY o.confirmada_em,o.id
    `, namespace)).rows
    let existing: ObjectIdentity | undefined
    for (const object of compatible) {
      try {
        await verifyCandidate(object)
        existing = object
        break
      } catch (error) {
        if (!(error instanceof ObjectIntegrityError)) throw error
        await recordObjectIncident(client, object.id)
      }
    }
    if (!existing && !observedVersion && file) {
      storageAttempted = true
      const uploaded = await storeFile(key, file, mime)
      if (uploaded.VersionId && uploaded.VersionId !== 'null') staged = uploaded.VersionId
    }
    const version = existing?.versao_fisica ?? observedVersion ?? staged
    if (!version || version === 'null') throw new ObjectIntegrityError()
    if (!existing) {
      await verifyCandidate({ id: '', ambiente: environment, destino: destination, bucket, chave: key,
        versao_fisica: version, sha256: digest, tamanho: proof.tamanho, mime, incidente: false })
    }
    const { rows: [result] } = await client.query<{ id: string | null }>('SELECT public.poc_vincular_objeto_midia($1,$2) AS id',
      await physicalProof(client, 'objeto_midia', id, proof.chave, environment, destination, bucket, recipe, version,
        digest, proof.tamanho, mime, existing?.id ?? null, operation, actor, existing?.chave ?? key))
    if (!result.id) throw new ObjectIntegrityError()
    committing = true
    await client.query('COMMIT')
  } catch (error) {
    // Só apagar a versão exata da escrita desta tentativa antes de qualquer commit.
    // Uma resposta incerta do armazenamento ou do commit exige reconciliação.
    let cleaned = false
    if (staged && !committing && await retainedMediaKey(client, key).then(retained => !retained, () => false)) {
      cleaned = await removeObject(key, staged).then(() => true, () => false)
    }
    await client.query('ROLLBACK').catch(() => undefined)
    if (storageAttempted && !cleaned) {
      await client.query(`INSERT INTO poc_audit (operador,ambiente,processo,operacao,entidade,regional,registro,resultado,correlacao)
        VALUES ($1,$2,'midia','reconciliar_tentativa','midias',$3,$4,'pendente',$5)`,
      [actor, environment, scope, String(id), randomUUID()]).catch(() => undefined)
    }
    throw error
  }
}
