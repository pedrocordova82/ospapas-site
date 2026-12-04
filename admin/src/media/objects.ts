import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import pg from 'pg'
import { adminConfig } from '../config.ts'
import { assertDisposableDatabaseIdentity, disposableDatabaseIdentityQuery } from '../experimental.ts'
import { assertOperational, requireDirectConnection, type DatabaseClient } from '../security/database.ts'
import { securityProof } from '../security/database-proof.ts'
import { publicationEnvironment } from '../publication/store.ts'
import { checkStorageBucket, fetchFile, fetchObject, headObject, removeObject, storage, storeFile } from './storage.ts'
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

export async function recognizedLegacy(client: DatabaseClient, key: string) {
  const result = await client.query(`
    SELECT 1 FROM midias_objetos_legados l WHERE l.chave_logica=$1
    AND NOT EXISTS (SELECT FROM midias_objetos_vinculos b WHERE b.chave_logica=l.chave_logica)
  `, [key])
  return Boolean(result.rowCount)
}

async function physicalMismatch(object: ObjectIdentity, missing = false): Promise<never> {
  if (object.id) await recordObjectIncident(object.id)
  throw new ObjectIntegrityError(missing)
}

async function storageFailure(error: unknown, object: ObjectIdentity): Promise<never> {
  const response = error as { name?: string; $metadata?: { httpStatusCode?: number } }
  if (response.$metadata?.httpStatusCode === 404 && response.name !== 'NoSuchBucket') {
    // Uma chave ausente só caracteriza incidente se o destino próprio estiver disponível.
    await checkStorageBucket()
    return physicalMismatch(object, true)
  }
  throw error
}

export async function checkPhysical(object: ObjectIdentity, proof?: ObjectProof) {
  const { bucket, destination } = storage()
  if (object.incidente || object.bucket !== bucket || object.destino !== destination ||
      object.ambiente !== publicationEnvironment() ||
      (proof && (object.sha256 !== proof.sha256 || object.tamanho !== proof.tamanho))) {
    throw new ObjectIntegrityError()
  }
  const head = await headObject(object.chave).catch(error => storageFailure(error, object))
  if (head.VersionId !== object.versao_fisica || head.DeleteMarker ||
      head.ContentLength !== object.tamanho || head.ContentType !== object.mime) await physicalMismatch(object)
}

export async function checkMediaObject(client: DatabaseClient, proof: ObjectProof, allowLegacy = true) {
  const object = await mediaIdentity(client, proof.chave)
  if (object) await checkPhysical(object, proof)
  else if (!allowLegacy || !await recognizedLegacy(client, proof.chave)) throw new ObjectIntegrityError()
  return object
}

export async function revalidateObjects(client: DatabaseClient, proofs: ObjectProof[], options: { legacy?: boolean; lock?: boolean } = {}) {
  const checked = new Map<string,ObjectIdentity>()
  for (const proof of new Map(proofs.map(proof => [proof.chave, proof])).values()) {
    const object = await mediaIdentity(client, proof.chave)
    if (!object) {
      if (!options.legacy || !await recognizedLegacy(client, proof.chave)) throw new ObjectIntegrityError()
      continue
    }
    if (object.sha256 !== proof.sha256 || object.tamanho !== proof.tamanho) throw new ObjectIntegrityError()
    if (checked.has(object.id)) continue
    await checkPhysical(object, proof)
    checked.set(object.id, object)
  }
  if (options.lock && checked.size) {
    const ids = [...checked.keys()].sort()
    for (const id of ids) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,502054))', [id])
    if ((await client.query('SELECT 1 FROM midias_objetos_incidentes WHERE objeto_id=ANY($1::uuid[]) LIMIT 1', [ids])).rowCount) {
      throw new ObjectIntegrityError()
    }
  }
}

async function readPhysical(object: ObjectIdentity, range?: string) {
  const result = await fetchObject(object.chave, range, object.versao_fisica).catch(error => storageFailure(error, object))
  const size = range ? Number(result.ContentRange?.split('/')[1]) : result.ContentLength
  if (result.VersionId !== object.versao_fisica || result.DeleteMarker || size !== object.tamanho || result.ContentType !== object.mime) {
    await result.Body?.transformToWebStream().cancel().catch(() => undefined)
    await physicalMismatch(object)
  }
  return result
}

export async function fetchMediaObject(client: DatabaseClient, key: string, range?: string, proof?: ObjectProof) {
  const object = await mediaIdentity(client, key)
  if (!object) {
    if (!await recognizedLegacy(client, key)) throw new ObjectIntegrityError()
    return { ...await fetchObject(key, range), identity: undefined }
  }
  await checkPhysical(object, proof)
  return { ...await readPhysical(object, range), identity: object }
}

export async function fetchMediaFile(client: DatabaseClient, key: string, path: string, maximum: number, proof?: ObjectProof) {
  const stored = await fetchMediaObject(client, key, undefined, proof)
  await fetchFile(key, path, maximum, Promise.resolve(stored))
  return stored.identity
}

export async function requireMatchingBytes(identity: ObjectIdentity | undefined, proof: ObjectProof, size: number, digest: string) {
  if (size !== proof.tamanho) throw new ObjectIntegrityError()
  if (digest !== proof.sha256) {
    if (identity) await physicalMismatch(identity)
    throw new ObjectIntegrityError()
  }
}

async function verifyCandidate(object: ObjectIdentity) {
  await checkPhysical(object)
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-objeto-'))
  try {
    const path = join(dir, 'objeto')
    await fetchFile(object.chave, path, object.tamanho, readPhysical(object))
    if (await hashFile(path) !== object.sha256) await physicalMismatch(object)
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

export async function physicalProof(client: DatabaseClient, operation: 'objeto_midia' | 'arquivo_midia' | 'reaproveitar_midia' | 'incidente_midia' | 'confirmar_objetos_midia',
  actor: number, ...args: unknown[]) {
  const { rows: [tx] } = await client.query<{ id: string }>('SELECT pg_current_xact_id()::text AS id')
  return securityProof([operation, tx.id, actor, ...args])
}

async function recordObjectIncident(objectID: string) {
  // Uma conexão separada evita perder a evidência num rollback ou esperar por uma vaga do pool que detectou a falha.
  requireDirectConnection()
  const { database, environment } = adminConfig()
  const client = new pg.Client({ connectionString: database.href, connectionTimeoutMillis: 5_000 })
  try {
    await client.connect()
    if (environment === 'dev') {
      const { rows: [row] } = await client.query<{ identity: string }>(disposableDatabaseIdentityQuery)
      assertDisposableDatabaseIdentity(database, row?.identity)
    }
    await client.query('BEGIN')
    await assertOperational(client)
    await client.query('SELECT public.poc_incidente_objeto_midia($1,$2)',
      await physicalProof(client, 'incidente_midia', 0, objectID))
    await client.query('COMMIT')
  } finally {
    await client.end()
  }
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
  settled?: () => Promise<void>
}) {
  const { id, scope, actor, proof, file, mime, recipe, operation, observedVersion } = input
  const { bucket, destination } = storage()
  const environment = publicationEnvironment()
  const digest = proof.sha256
  const key = observedVersion ? proof.chave : `${proof.chave}/${randomUUID()}`
  let staged: string | undefined
  let committing = false
  let storageAttempted = false
  let settled = false
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
  try {
    const namespace = [environment, destination, bucket, scope, recipe, digest, proof.tamanho, mime]
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 502053))', [JSON.stringify(namespace)])
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,502055))', [proof.chave])
    const bound = await mediaIdentity(client, proof.chave)
    if (bound) {
      await checkPhysical(bound, proof)
      await client.query('COMMIT')
      settled = true
      return
    }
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
    settled = true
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
    settled = !storageAttempted || cleaned
    throw error
  } finally {
    if (settled) await input.settled?.().catch(() => undefined)
  }
}
