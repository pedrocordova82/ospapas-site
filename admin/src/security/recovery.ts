import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Payload } from 'payload'
import { assertDisposableDatabase } from '../experimental.ts'
import { mediaPool } from '../media/model.ts'
import { storage } from '../media/storage.ts'
import { fileKey, hash, hashPattern, idPattern, isEnvironment, jsonBytes, mediaPattern, parsePointer, sections,
  type Environment } from '../publication/contract.ts'
import { readRelease, readSnapshot } from '../publication/releases.ts'
import { recoveryRevocations } from '../publication/journal.ts'
import { initializeEvidence } from '../publication/evidence.ts'
import { destinations, manifestKey, publicationEnvironment, ReleaseStore } from '../publication/store.ts'
import { mediaRevocationsPending } from './coordination.ts'
import { securityProof } from './database-proof.ts'
import { assertOperational, type DatabaseClient } from './database.ts'
import { postgres, query, samePostgresMajor } from './recovery-db.ts'
import { maximumObject, readObject, RecoveryStorage } from './recovery-storage.ts'

const schema = '02g-1'
type Area = 'privado' | 'releases' | 'media'
type Physical = { id: string; version: string; destination: string; bucket: string }
type PrivateReference = {
  key: string; digest: string | null; size: number | null; mime: string | null; physical: Physical | null; admissible: boolean
}
type Entry = {
  area: Area; key: string; sha256: string; size: number; type: string; etag: string | null; version: string | null; physical?: Physical
}
type Checksum = { sha256: string; size: number }
type Catalog = {
  format: 1; schema: typeof schema; id: string; environment: Environment; createdAt: string; postgres: number
  database: string; dump: Checksum; autorizacoes?: Checksum; objects: Entry[]
}
const privateKey = /^privado\/(?:originais\/[0-9a-f-]{36}|derivados\/[0-9a-f-]{36}\/\d+\/(?:otimizado|miniatura|poster))$/
const pinnedKey = /^privado\/(?:originais\/[0-9a-f-]{36}|derivados\/[0-9a-f-]{36}\/\d+\/(?:otimizado|miniatura|poster))\/[0-9a-f-]{36}$/
const releaseKey = /^releases\/[0-9a-f-]{36}\/(?:diretoria|sedes|membros|agenda|eventos|manifest)\.json$/
const archiveKey = (id: string) => `sets/${id}/database`
const authorizationsKey = (id: string) => `sets/${id}/autorizacoes-midias`
const catalogKey = (id: string) => `sets/${id}/catalog`
const blobKey = (digest: string) => `blobs/${digest}`

function privateReferences(versioned: boolean, physical: boolean, explicitLegacy = false) {
  return `
    WITH refs AS (
      SELECT origem AS key, digest, NULL::integer AS size FROM midias WHERE origem IS NOT NULL
      UNION ALL SELECT otimizado, NULL, NULL FROM midias WHERE otimizado IS NOT NULL
      UNION ALL SELECT miniatura, NULL, NULL FROM midias WHERE miniatura IS NOT NULL
      UNION ALL SELECT poster, NULL, NULL FROM midias WHERE poster IS NOT NULL
      ${versioned ? `UNION ALL SELECT file->>'chave', file->>'sha256', (file->>'tamanho')::integer
        FROM midias_versoes CROSS JOIN LATERAL jsonb_each(arquivos) AS files(role, file)` : ''}
    )
    SELECT DISTINCT key, digest, size, NULL::text AS mime, NULL::jsonb AS physical,
      ${explicitLegacy ? 'EXISTS (SELECT FROM midias_objetos_legados l WHERE l.chave_logica=refs.key)' : 'true'} AS admissible
    FROM refs
    ${physical ? `WHERE NOT EXISTS (SELECT FROM midias_objetos_vinculos v WHERE v.chave_logica=refs.key)
      UNION ALL SELECT chave,sha256,tamanho,mime,
        jsonb_build_object('id',id,'version',versao_fisica,'destination',destino,'bucket',bucket),true
      FROM midias_objetos` : ''}
    ORDER BY key
  `
}

function verified(bytes: Buffer, expected: { sha256: string; size: number }) {
  if (bytes.length !== expected.size || hash(bytes) !== expected.sha256) throw new Error('Checksum ou tamanho divergente.')
  return bytes
}

function validEntry(entry: Entry) {
  if (!entry || typeof entry.key !== 'string' || !hashPattern.test(entry.sha256) ||
      !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > maximumObject ||
      typeof entry.type !== 'string' || entry.type.length > 128) return false
  if (entry.area === 'privado') return (privateKey.test(entry.key) || (Boolean(entry.physical) && pinnedKey.test(entry.key))) && (!entry.physical ||
    (typeof entry.physical.id === 'string' && idPattern.test(entry.physical.id) &&
      typeof entry.physical.version === 'string' && Boolean(entry.physical.version) && entry.physical.version !== 'null' &&
      entry.physical.version === entry.version && typeof entry.physical.destination === 'string' &&
      typeof entry.physical.bucket === 'string'))
  if (entry.area === 'media') return mediaPattern.test(entry.key)
  return entry.area === 'releases' && (entry.key === manifestKey || releaseKey.test(entry.key))
}

async function securityEvent(client: DatabaseClient, operation: string, environment: Environment, id: string, result: string) {
  await client.query(`INSERT INTO poc_audit (processo, ambiente, operacao, entidade, registro, resultado, correlacao)
    VALUES ('recuperacao', $1, $2, 'backup', $3::uuid::text, $4, $3::uuid)`, [environment, operation, id, result])
}

export async function backup(payload: Payload) {
  const start = performance.now()
  const environment = publicationEnvironment()
  if (process.env.POC_RECOVERY_MAINTENANCE !== '1') throw new Error('Pause os escritores e confirme a manutenção local.')
  const database = await assertDisposableDatabase()
  const recovery = new RecoveryStorage(environment)
  const source = storage()
  const releaseStore = new ReleaseStore(environment)
  if ([source.bucket, ...Object.values(releaseStore.buckets)].includes(recovery.bucket)) {
    recovery.close()
    throw new Error('Separe o destino do backup dos buckets operacionais.')
  }
  const id = randomUUID()
  const client = await mediaPool(payload).connect()
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-backup-'))
  let connectionError: Error | undefined
  const connectionLost = (error: Error) => { connectionError = error }
  client.on('error', connectionLost)
  try {
    const run = await postgres(database, dir)
    const version = await samePostgresMajor(run, 'pg_dump')
    const archive = join(dir, 'snapshot.dump')
    await client.query('BEGIN')
    await assertOperational(client)
    await client.query('SELECT pg_advisory_xact_lock(502011)')
    // A leitura do pg_dump é compatível com SHARE. Escritores e novos workers aguardam.
    await client.query('SELECT public.poc_lock_backup()')
    const { rows: [busy] } = await client.query(`SELECT
      EXISTS (SELECT 1 FROM publicacoes WHERE estado = 'processando' OR etag_em_ativacao IS NOT NULL) OR
      EXISTS (SELECT 1 FROM poc_security_intents WHERE estado = 'pendente') OR
      EXISTS (SELECT 1 FROM midias WHERE fase IN ('recebendo', 'processando')) AS pending
    `)
    if (busy.pending || await mediaRevocationsPending(client, environment)) throw new Error('Reconcilie os trabalhos em andamento antes do backup.')
    const pointer = await releaseStore.pointer()
    const createdAt = new Date().toISOString()
    const { rows: [{ xid }] } = await client.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid')
    const { rows: [sealed] } = await client.query<{ historico: object | null }>(
      'SELECT public.poc_exportar_autorizacoes_midia($1,$2) AS historico', securityProof(['backup_midia', xid]),
    )
    if (!sealed?.historico) throw new Error('Exportação protegida de autorizações indisponível.')
    const authorizationData = jsonBytes(sealed.historico)
    const dumpStart = performance.now()
    await run('pg_dump', ['-w', '--format=custom', '--compress=6', '--no-owner', '--no-acl',
      '--exclude-schema=ospapas_private', '--exclude-table-data=public.users_sessions', '--exclude-table-data=public.poc_recovery_guard',
      '--exclude-table-data=public.midias_autorizacoes', '--exclude-table-data=public.midias_revogacoes_evidencias', '--file', archive])
    const dumpMs = Math.round(performance.now() - dumpStart)
    if ((await stat(archive)).size > maximumObject) throw new Error('Arquivo do banco excede o limite do ensaio.')
    const bytes = await readFile(archive)
    const objects: Entry[] = []
    let sourceReads = 0
    const copy = async (area: Area, key: string, digest?: string, match?: string, size?: number, physical?: Physical, mime?: string) => {
      const previous = objects.find(entry => entry.key === key && entry.area === area && entry.physical?.id === physical?.id)
      if (previous) {
        if ((digest && previous.sha256 !== digest) || (size != null && previous.size !== size)) {
          throw new Error('Inventário de mídia inconsistente.')
        }
        return
      }
      const bucket = area === 'privado' ? source.bucket : releaseStore.buckets[area]
      if (physical && (physical.destination !== source.destination || physical.bucket !== bucket)) {
        throw new Error('Identidade física pertence a outro destino.')
      }
      sourceReads++
      const object = await readObject(source.client, bucket, key, physical?.version)
      const sha256 = hash(object.bytes)
      const entry = { area, key, sha256, size: object.bytes.length, type: object.type, etag: object.etag, version: object.version, ...(physical ? { physical } : {}) }
      if (!validEntry(entry) || (digest && sha256 !== digest) || (match && object.etag !== match) || (size != null && entry.size !== size) || (mime && entry.type !== mime)) {
        throw new Error('Inventário de mídia ou release inconsistente.')
      }
      await recovery.put(blobKey(sha256), object.bytes, true)
      objects.push(entry)
    }
    await recovery.prepare()
    if (pointer?.value.linhagem && !pointer.value.diario) await initializeEvidence(recovery, pointer.value.linhagem)
    if (pointer) await recoveryRevocations(recovery, undefined, pointer.value)
    const refs = await client.query<PrivateReference>(privateReferences(true, true, true))
    for (const { key, digest, size, physical, mime, admissible } of refs.rows) {
      if (!admissible) throw new Error('Referência sem identidade física ou proveniência legada.')
      if (!privateKey.test(key) && !(physical && pinnedKey.test(key))) throw new Error('Chave privada incompatível.')
      await copy('privado', key, digest ?? undefined, undefined, size ?? undefined, physical ?? undefined, mime ?? undefined)
    }
    if (pointer) {
      await copy('releases', manifestKey, undefined, pointer.etag)
      for (const ref of [pointer.value.ativa, ...pointer.value.anteriores]) {
        const release = await readRelease(releaseStore, ref)
        await readSnapshot(releaseStore, ref, release)
        await copy('releases', fileKey(ref.id, 'manifest'), ref.checksum)
        for (const section of sections) await copy('releases', fileKey(ref.id, section), release.arquivos[section].checksum)
        for (const key of release.midias) await copy('media', key, key.split('/')[1].split('.')[0])
      }
    }
    if ((await releaseStore.pointer())?.etag !== pointer?.etag) throw new Error('O manifesto mudou durante a captura.')
    const catalog: Catalog = {
      format: 1, schema, id, environment, postgres: version, database: database.pathname,
      createdAt, dump: { size: bytes.length, sha256: hash(bytes) },
      autorizacoes: { size: authorizationData.length, sha256: hash(authorizationData) }, objects,
    }
    await recovery.put(archiveKey(id), bytes)
    await recovery.put(authorizationsKey(id), authorizationData)
    await client.query('COMMIT')
    const verifyStart = performance.now()
    await verifyContent(recovery, catalog)
    verified(await recovery.get(authorizationsKey(id)), catalog.autorizacoes!)
    const verifyMs = Math.round(performance.now() - verifyStart)
    const inventory = jsonBytes(catalog)
    await recovery.put(catalogKey(id), inventory)
    await securityEvent(client, 'backup', environment, id, 'sucesso')
    return { id, dumpMs, verifyMs, dumpBytes: bytes.length, inventoryBytes: inventory.length,
      objects: objects.length, operations: recovery.operations + releaseStore.operations + sourceReads,
      elapsedMs: Math.round(performance.now() - start), rssKiB: process.resourceUsage().maxRSS }
  } catch (error) {
    if (!connectionError) {
      await client.query('ROLLBACK').catch(() => undefined)
      await securityEvent(client, 'backup', environment, id, 'falha').catch(() => undefined)
    }
    throw error
  } finally {
    client.off('error', connectionLost)
    client.release(connectionError)
    recovery.close()
    await rm(dir, { recursive: true, force: true })
  }
}

async function verifyContent(recovery: RecoveryStorage, catalog: Catalog) {
  const archive = verified(await recovery.get(archiveKey(catalog.id)), catalog.dump)
  const seen = new Set<string>()
  for (const entry of catalog.objects) {
    const key = `${entry.area}/${entry.key}`
    if (!validEntry(entry) || seen.has(key)) throw new Error('Inventário inválido ou duplicado.')
    verified(await recovery.get(blobKey(entry.sha256)), entry)
    seen.add(key)
  }
  return archive
}

export async function restore(payload: Payload, id: string, target: string, environment: Environment, label: string) {
  const start = performance.now()
  if (!idPattern.test(id) || !/^[a-z0-9]{4,12}$/.test(label) || !isEnvironment(environment) ||
      environment !== publicationEnvironment()) throw new Error('Autorização explícita do mesmo ambiente é obrigatória.')
  const source = await assertDisposableDatabase()
  const database = await assertDisposableDatabase(target)
  if (database.pathname === source.pathname) throw new Error('A recuperação exige um banco diferente da origem.')
  if (database.username === source.username) throw new Error('Use identidade PostgreSQL separada para a recuperação.')
  const recovery = new RecoveryStorage(environment)
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-restauro-'))
  const quarantine = `${recovery.bucket}-q-${label}`
  try {
    const catalog: Catalog = JSON.parse((await recovery.get(catalogKey(id))).toString())
    if (catalog?.format !== 1 || catalog.schema !== schema || catalog.id !== id || catalog.environment !== environment ||
        catalog.database === database.pathname || !Array.isArray(catalog.objects) || catalog.objects.length > 10_000 ||
        !catalog.dump || !hashPattern.test(catalog.dump.sha256)) throw new Error('Backup incompleto ou incompatível.')
    const run = await postgres(database, dir)
    if (await samePostgresMajor(run, 'pg_restore') !== catalog.postgres) throw new Error('Backup de outra versão do PostgreSQL.')
    if (await query(run, "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace") !== '0') {
      throw new Error('A recuperação exige um banco vazio.')
    }
    if ([storage().bucket, ...Object.values(destinations(environment))].includes(quarantine)) {
      throw new Error('O destino da recuperação deve ser isolado.')
    }
    const verifyStart = performance.now()
    const bytes = await verifyContent(recovery, catalog)
    const verifyMs = Math.round(performance.now() - verifyStart)
    const archive = join(dir, 'snapshot.dump')
    await writeFile(archive, bytes, { flag: 'wx', mode: 0o600 })
    const restoreStart = performance.now()
    await run('pg_restore', ['-w', '--dbname', database.pathname.slice(1),
      '--single-transaction', '--exit-on-error', '--no-owner', '--no-privileges', archive])
    const restoreMs = Math.round(performance.now() - restoreStart)
    const reconcileStart = performance.now()
    await query(run, `BEGIN;
      INSERT INTO poc_recovery_guard VALUES (1, true);
      UPDATE publicacoes SET estado = 'quarentena', expira = NULL WHERE estado IN ('pendente', 'processando', 'falhou');
      COMMIT`)
    const hasQuotas = await query(run, "SELECT to_regclass('public.midias_politica_cotas') IS NOT NULL") === 't'
    const cotas = hasQuotas ? JSON.parse(await query(run, `
      WITH uso AS (SELECT regional_id,sum(tamanho) AS bytes,bool_or(inconsistente) AS indeterminado
        FROM midias_cota_exp WHERE utilizada OR reservada GROUP BY regional_id)
      SELECT json_build_object('revisao',p.revisao::text,'regime',CASE WHEN p.nacional IS NULL THEN 'compartilhado' ELSE 'distribuido' END,
        'validacao',CASE WHEN (SELECT coalesce(sum(bytes),0) FROM uso)>p.global OR
          (p.nacional IS NOT NULL AND p.nacional+(SELECT coalesce(sum(bytes),0) FROM midias_cotas_unidades)>p.global)
          OR EXISTS (SELECT FROM uso u LEFT JOIN midias_cotas_unidades c ON c.unidade=u.regional_id
            WHERE u.indeterminado OR u.bytes>CASE WHEN p.nacional IS NULL THEN 268435456
              WHEN u.regional_id IS NULL THEN p.nacional ELSE coalesce(c.bytes,0) END)
          OR EXISTS (SELECT FROM midias_cota_exp WHERE inconclusa)
          THEN 'revisao_obrigatoria' ELSE 'consistente' END)
      FROM midias_politica_cotas p WHERE p.id=1
    `)) as { revisao: string; regime: string; validacao: string } : null
    const useHistory = await query(run, "SELECT to_regclass('public.midias_autorizacoes') IS NOT NULL") === 't'
    if (useHistory) {
      if (!catalog.autorizacoes) throw new Error('Backup sem o histórico protegido de autorizações.')
      const data = verified(await recovery.get(authorizationsKey(id)), catalog.autorizacoes).toString('base64')
      const script = join(dir, 'autorizacoes.sql')
      await writeFile(script, `BEGIN;
        INSERT INTO public.midias_autorizacoes SELECT * FROM jsonb_populate_recordset(NULL::public.midias_autorizacoes,
          convert_from(decode('${data}','base64'),'UTF8')::jsonb->'autorizacoes');
        INSERT INTO public.midias_revogacoes_evidencias SELECT * FROM jsonb_populate_recordset(NULL::public.midias_revogacoes_evidencias,
          convert_from(decode('${data}','base64'),'UTF8')::jsonb->'evidencias');
        COMMIT`, { flag: 'wx', mode: 0o600 })
      await run('psql', ['-X', '-qw', '-v', 'ON_ERROR_STOP=1', '-f', script])
    }
    const versioned = await query(run, "SELECT to_regclass('public.midias_versoes') IS NOT NULL") === 't'
    const physical = await query(run, "SELECT to_regclass('public.midias_objetos') IS NOT NULL") === 't'
    const explicitLegacy = await query(run, "SELECT to_regclass('public.midias_objetos_legados') IS NOT NULL") === 't'
    const refs: PrivateReference[] = JSON.parse(await query(run,
      `SELECT coalesce(json_agg(refs), '[]') FROM (${privateReferences(versioned, physical, explicitLegacy)}) refs`))
    if (refs.some(({ key, digest, size, mime, physical, admissible }) => !admissible || !catalog.objects.some(entry => entry.area === 'privado' &&
      entry.key === key && (digest == null || entry.sha256 === digest) && (size == null || entry.size === size) &&
      (mime == null || entry.type === mime) && (physical == null || (entry.physical?.id === physical.id &&
        entry.physical.version === physical.version && entry.physical.bucket === physical.bucket &&
        entry.physical.destination === physical.destination))))) {
      throw new Error('O inventário não cobre as referências restauradas.')
    }
    const manifest = catalog.objects.find(entry => entry.area === 'releases' && entry.key === manifestKey)
    let archived: ReturnType<typeof parsePointer> | undefined
    if (manifest) {
      const bytes = verified(await recovery.get(blobKey(manifest.sha256)), manifest)
      archived = parsePointer(JSON.parse(bytes.toString()), environment)
      const { id: release, sequencia } = archived.ativa
      const matched = await query(run, `SELECT count(*) FROM publicacoes WHERE id = ${sequencia} AND release = '${release}'
        AND ambiente = '${environment}' AND estado = 'publicado'`)
      if (matched !== '1') throw new Error('O manifesto arquivado diverge da fila restaurada.')
    }
    const store = new ReleaseStore(environment)
    const current = await store.pointer()
    if (!current) throw new Error('Sem manifesto atual para verificar o diário de revogações.')
    const revocations = await recoveryRevocations(recovery, archived, current.value)
    const { rows: [{ pending }] } = await mediaPool(payload).query<{ pending: boolean }>(`
      SELECT EXISTS (SELECT FROM midias_revogacoes WHERE NOT (id=ANY($1::uuid[])))
        OR EXISTS (SELECT FROM poc_security_intents WHERE estado='pendente') AS pending
    `, [revocations.media.map(row => row.id)])
    if (pending) throw new Error('Revogação sem desfecho independente. Mantenha o destino em quarentena.')
    if (revocations.media.length) {
      const data = Buffer.from(JSON.stringify(revocations.media)).toString('base64')
      const resumes = Buffer.from(JSON.stringify(revocations.resumptions)).toString('base64')
      const script = join(dir, 'revogacoes.sql')
      await writeFile(script, `BEGIN;
        CREATE TABLE IF NOT EXISTS public.poc_recovery_midias_revogacoes(id uuid PRIMARY KEY,escopo jsonb NOT NULL);
        INSERT INTO public.poc_recovery_midias_revogacoes
          SELECT * FROM jsonb_to_recordset(convert_from(decode('${data}','base64'),'UTF8')::jsonb) AS r(id uuid,escopo jsonb);
        DO $recovery$
        BEGIN
          IF to_regclass('public.midias_revogacoes') IS NOT NULL THEN
            IF EXISTS (SELECT FROM public.midias_revogacoes r LEFT JOIN public.poc_recovery_midias_revogacoes e USING(id)
                WHERE r.escopo IS DISTINCT FROM (e.escopo-'referenciaEvidencia')) THEN
              RAISE EXCEPTION 'Revogação restaurada diverge do diário.';
            END IF;
            INSERT INTO public.midias_revogacoes SELECT id,escopo-'referenciaEvidencia'
              FROM public.poc_recovery_midias_revogacoes ON CONFLICT DO NOTHING;
            INSERT INTO public.midias_revogacoes_evidencias SELECT id,escopo->>'referenciaEvidencia'
              FROM public.poc_recovery_midias_revogacoes WHERE escopo ? 'referenciaEvidencia' ON CONFLICT DO NOTHING;
          END IF;
        END $recovery$;
        INSERT INTO public.poc_audit(operador,ambiente,processo,operacao,entidade,registro,resultado,correlacao)
          SELECT r.responsavel,'${environment}','recuperacao','recuperar_retomada_midia','midias_revogacoes',
            r.operacao::text,'sucesso',r.correlacao
          FROM jsonb_to_recordset(convert_from(decode('${resumes}','base64'),'UTF8')::jsonb)
            AS r(responsavel integer,operacao uuid,correlacao uuid)
          WHERE NOT EXISTS (SELECT FROM public.poc_audit a WHERE a.correlacao=r.correlacao AND a.operacao='retomar_revogacao');
        COMMIT`, { flag: 'wx', mode: 0o600 })
      await run('psql', ['-X', '-qw', '-v', 'ON_ERROR_STOP=1', '-f', script])
    }
    await query(run, `CREATE TABLE poc_recovery_revocations (
        alvo text PRIMARY KEY, fonte text NOT NULL
      );
      INSERT INTO poc_recovery_revocations
        SELECT alvo, '${current.value.ativa.id}' FROM jsonb_array_elements_text(
          '${JSON.stringify(revocations.targets)}'::jsonb) AS alvo`)
    await recovery.prepare(quarantine)
    const remapped: { id: string; bucket: string; key: string; version: string }[] = []
    if (physical) await recovery.versionQuarantine(quarantine)
    for (const entry of catalog.objects) {
      const bytes = verified(await recovery.get(blobKey(entry.sha256)), entry)
      // O manifesto fica no arquivo de quarentena, fora do caminho resolvido pelo consumidor.
      const key = `${entry.area}/${entry.key}`
      const output = await recovery.putObject(quarantine, key, bytes, entry.type)
      if (entry.physical) {
        const version = output.VersionId
        if (!version || version === 'null') throw new Error('O destino isolado não forneceu identidade física.')
        const object = await readObject(recovery.client, quarantine, key, version)
        verified(object.bytes, entry)
        if (object.type !== entry.type) throw new Error('Tipo incompatível no destino isolado.')
        remapped.push({ id: entry.physical.id, bucket: quarantine, key, version })
      }
    }
    if (physical) {
      const mapping = Buffer.from(JSON.stringify(remapped)).toString('base64')
      await query(run, `CREATE TABLE public.poc_recovery_midias_objetos (
        objeto_id uuid PRIMARY KEY REFERENCES public.midias_objetos(id),
        bucket text NOT NULL, chave text NOT NULL, versao_fisica text NOT NULL CHECK (versao_fisica NOT IN ('','null')),
        UNIQUE (bucket,chave,versao_fisica));
        INSERT INTO public.poc_recovery_midias_objetos
          SELECT id,bucket,key,version FROM jsonb_to_recordset(convert_from(decode('${mapping}','base64'),'UTF8')::jsonb)
            AS m(id uuid,bucket text,key text,version text)`)
    }
    if (physical) {
      const { rows: incidents } = await mediaPool(payload).query(`
        SELECT o.id,o.ambiente,o.destino,o.bucket,o.chave,o.versao_fisica,o.sha256,o.tamanho,i.detectado_em::text
        FROM midias_objetos_incidentes i JOIN midias_objetos o ON o.id=i.objeto_id WHERE o.ambiente=$1
      `, [environment])
      const encoded = Buffer.from(JSON.stringify(incidents)).toString('base64')
      await query(run, `
        INSERT INTO public.midias_objetos_incidentes (objeto_id,detectado_em)
        SELECT o.id,i.detectado_em FROM jsonb_to_recordset(convert_from(decode('${encoded}','base64'),'UTF8')::jsonb)
          AS i(id uuid,ambiente text,destino text,bucket text,chave text,versao_fisica text,sha256 text,tamanho integer,detectado_em timestamptz)
        JOIN public.midias_objetos o ON
          ROW(o.id,o.ambiente,o.destino,o.bucket,o.chave,o.versao_fisica,o.sha256,o.tamanho)
          = ROW(i.id,i.ambiente,i.destino,i.bucket,i.chave,i.versao_fisica,i.sha256,i.tamanho)
        ON CONFLICT DO NOTHING`)
    }
    if ((await store.pointer())?.etag !== current.etag) {
      throw new Error('Manifesto mudou durante a recuperação. Mantenha o destino em quarentena.')
    }
    await query(run, `INSERT INTO poc_audit (processo, ambiente, operacao, entidade, registro, resultado, correlacao)
      VALUES ('recuperacao', '${environment}', 'restaurar', 'backup', '${id}', 'quarentena', '${id}')`)
    await securityEvent(mediaPool(payload), 'restaurar', environment, id, 'sucesso')
    return { id, quarantine, objects: catalog.objects.length, verifyMs, restoreMs, cotas,
      revocationsAfterBackup: revocations.later, promotion: 'revisao_obrigatoria',
      reconciliacaoIncidentes: 'revisao_obrigatoria',
      reconcileMs: Math.round(performance.now() - reconcileStart), operations: recovery.operations + store.operations,
      elapsedMs: Math.round(performance.now() - start), rssKiB: process.resourceUsage().maxRSS }
  } catch (error) {
    await securityEvent(mediaPool(payload), 'restaurar', environment, id, 'falha').catch(() => undefined)
    throw error
  } finally {
    recovery.close()
    await rm(dir, { recursive: true, force: true })
  }
}
