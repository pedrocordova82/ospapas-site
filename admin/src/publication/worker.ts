import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Payload } from 'payload'
import { relationID } from '../access/policies.ts'
import { approvedPhoto, isApprovedVideo } from '../media/approval.ts'
import { limits, mediaPool } from '../media/model.ts'
import type { MediaFiles } from '../media/versions.ts'
import { fetchFile } from '../media/storage.ts'
import { assertOperational, requireDirectConnection, type DatabaseClient } from '../security/database.ts'
import { securityProof } from '../security/database-proof.ts'
import { securitySuspended } from '../security/coordination.ts'
import { publicationRefusal, type PublicationRequest } from './authorization.ts'
import {
  assetsOf, emptySnapshot, fileKey, hash, jsonBytes, parsePointer, parseRelease, parseSection, sections,
  validateSnapshot, version, maxPublicJSON, type Asset, type Pointer, type Release, type Rows, type Section,
  type Snapshot, type Video,
} from './contract.ts'
import { stableID, type PendingRow } from './projection.ts'
import { mediaRevocation } from '../media/uses.ts'
import { recordRevocation } from './journal.ts'
import { assertLatestEvidence, reserveEvidence, settleEvidence } from './evidence.ts'
import { RecoveryStorage } from '../security/recovery-storage.ts'
import { readSnapshot } from './releases.ts'
import { missing, publicationEnvironment, ReleaseStore } from './store.ts'

type Job = PublicationRequest & { id: number; release: string; created_at: Date; tentativas: string; etag_em_ativacao: string | null }
type Source = { source: string; sha256: string; tamanho: number; version: string; generation: string }
type PublicImage = Source & { alt: string }
type Approved = { capa?: PublicImage; autorizacao?: string; video?: Source & { poster: PublicImage } }
type Hooks = {
  beforeActivate?: () => Promise<void>
  afterActivate?: () => Promise<void>
}

class Refusal extends Error {}

async function readApprovals(client: DatabaseClient, selected: PendingRow[], lock: boolean) {
  const result = new Map<string, Approved>()
  const load = async (id: number) => {
    if (lock) await client.query('SELECT id FROM midias WHERE id=$1 FOR SHARE', [id])
    const { rows: [asset] } = await client.query<Record<string, unknown> & {
      arquivos: MediaFiles | null; versao: string | null; geracao_divulgacao: string;
    }>(`
      SELECT m.tipo,m.fase,m.regional_id AS regional,m.digest,m.otimizado,m.publicado,m.alt,m.poster,m.posterior,
        m.geracao_divulgacao,v.id AS versao,v.arquivos,v.poster_versao_id
      FROM midias m LEFT JOIN midias_vigentes v ON v.midia_id=m.id WHERE m.id=$1
    `, [id])
    return asset
  }
  const source = (asset: Awaited<ReturnType<typeof load>>, kind: 'otimizado' | 'poster'): Source => {
    const proof = asset?.arquivos?.[kind]
    if (!asset?.versao || !proof) throw new Refusal('midia_invalida')
    return { source: proof.chave, sha256: proof.sha256, tamanho: proof.tamanho, version: asset.versao, generation: asset.geracao_divulgacao }
  }
  const image = async (id: number, regional: number | undefined, contextualAlt?: string) => {
    const asset = await load(id)
    const reference = approvedPhoto(asset, regional, contextualAlt)
    if (!reference) throw new Refusal('midia_invalida')
    return { ...source(asset, 'otimizado'), alt: reference.alt }
  }
  for (const record of selected) {
    const dependencies: Approved = {}
    if (record.capa) {
      dependencies.capa = await image(record.capa, record.unidade, record.colecao === 'sedes' ? record.altCapa : undefined)
      const { rows: [grant] } = await client.query(`
        SELECT a.autorizacao FROM midias_uso_atual u,
          LATERAL public.poc_estado_uso_midia(u.id,'site_institucional') a
        WHERE u.entidade='regionais' AND u.registro=$1 AND u.contexto='capa' AND u.midia_id=$2 AND a.estado='vigente'
      `, [record.sourceId, record.capa])
      if (!grant || grant.autorizacao !== record.autorizacaoCapa) throw new Refusal('autorizacao_midia_revogada')
      dependencies.autorizacao = grant.autorizacao
    }
    if (record.video) {
      const asset = await load(record.video)
      if (!isApprovedVideo(asset, record.unidade)) throw new Refusal('midia_invalida')
      const custom = relationID(asset.posterior)
      if (asset.posterior != null && !custom) throw new Refusal('midia_invalida')
      const title = record.dado && 'titulo' in record.dado ? record.dado.titulo : ''
      const poster = custom ? await image(custom, record.unidade) : {
        ...source(asset, 'poster'), alt: `Quadro do vídeo ${title}`.slice(0, 250),
      }
      if (custom && poster.version !== asset.poster_versao_id) throw new Refusal('midia_invalida')
      dependencies.video = { ...source(asset, 'otimizado'), poster }
    }
    result.set(record.id, dependencies)
  }
  return result
}

async function approvalSnapshot(client: DatabaseClient, selected: PendingRow[]) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try {
    const result = await readApprovals(client, selected, false)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

async function copyMedia(
  store: ReleaseStore,
  proof: Source,
  extension: 'mp4' | 'webp',
  revoked: Set<string>,
) {
  const { source } = proof
  if (!/^privado\/derivados\/[0-9a-f-]{36}\/\d+\/(?:otimizado|poster)$/.test(source)) {
    throw new Refusal('midia_invalida')
  }
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-pub-'))
  try {
    const filename = join(dir, 'derivado')
    try {
      await fetchFile(source, filename, extension === 'mp4' ? limits.video : limits.imagem)
    } catch (error) {
      if (missing(error)) throw new Refusal('midia_ausente')
      throw error
    }
    store.operations++
    const bytes = await readFile(filename)
    const digest = hash(bytes)
    if (bytes.length !== proof.tamanho || digest !== proof.sha256) throw new Refusal('midia_invalida')
    const key = `midias/${digest}.${extension}`
    if (!bytes.length || revoked.has(key)) throw new Refusal('conteudo_revogado')
    try {
      await store.verifyMedia(key)
      store.reused++
    } catch (error) {
      if (!missing(error)) throw error
      await store.putImmutable('media', key, bytes, extension === 'mp4' ? 'video/mp4' : 'image/webp')
    }
    return key
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}

async function patchSnapshot(
  store: ReleaseStore,
  snapshot: Snapshot,
  selected: PendingRow[],
  revoked: string[],
  approvals: Map<string, Approved>,
) {
  const denied = new Set(revoked)
  const copied = new Map<string, string>()
  const copy = async (proof: Source, extension: 'mp4' | 'webp') => {
    const key = `${proof.source}:${proof.sha256}`
    if (!copied.has(key)) copied.set(key, await copyMedia(store, proof, extension, denied))
    return copied.get(key)!
  }
  const removedUnits = new Set<string>()
  for (const item of selected) {
    const rows: Rows[typeof item.colecao][] = snapshot[item.colecao]
    const index = rows.findIndex(row => row.id === item.id)
    if (item.dado === null) {
      if (index >= 0) rows.splice(index, 1)
      if (item.colecao === 'sedes') removedUnits.add(item.id)
      continue
    }
    if (denied.has(item.id)) throw new Refusal('conteudo_revogado')
    const next = { ...item.dado }
    const { capa, video } = approvals.get(item.id) ?? {}
    if (capa) {
      const cover: Asset = { arquivo: await copy(capa, 'webp'), alt: capa.alt }
      Object.assign(next, { capa: cover })
    }
    if (video) {
      const current: Video = {
        arquivo: await copy(video, 'mp4'),
        poster: { arquivo: await copy(video.poster, 'webp'), alt: video.poster.alt },
      }
      Object.assign(next, { video: current })
    }
    if (index < 0) rows.push(next)
    else rows[index] = next
  }
  for (const section of sections) {
    const rows: Rows[typeof section][] = snapshot[section]
    for (let i = rows.length - 1; i >= 0; i--) {
      if (rows[i].regional && removedUnits.has(rows[i].regional!)) rows.splice(i, 1)
    }
  }
}

function revoke(snapshot: Snapshot, target: string) {
  const units = new Set(snapshot.sedes.filter(unit => unit.id === target || assetsOf(unit).includes(target)).map(unit => unit.id))
  for (const section of sections) {
    const rows: Rows[typeof section][] = snapshot[section]
    for (let i = rows.length - 1; i >= 0; i--) {
      const item = rows[i]
      if (item.id === target || (item.regional && units.has(item.regional)) || assetsOf(item).includes(target)) rows.splice(i, 1)
    }
  }
}

const revocationActions = new Set(['revogar','revogar_midia'])

async function restoreAllowed(client: DatabaseClient, snapshot: Snapshot) {
  const { rows } = await client.query<{ escopo: unknown }>('SELECT escopo FROM midias_revogacoes')
  const sectionByEntity: Record<string, Section> = { regionais: 'sedes', membros: 'membros', diretoria: 'diretoria',
    agenda: 'agenda', eventos: 'eventos' }
  for (const row of rows) {
    const scope = mediaRevocation(row.escopo)
    const keys = new Set(scope.chaves)
    if (scope.alcance === 'utilizacao') {
      const section = sectionByEntity[scope.entidade ?? '']
      const record = section && snapshot[section].find(value => value.id === stableID(section, scope.registro!))
      if (record && (!keys.size || assetsOf(record).some(key => keys.has(key)))) throw new Refusal('conteudo_revogado')
    } else if (sections.some(section => snapshot[section].some(record => assetsOf(record).some(key => !keys.size || keys.has(key))))) {
      throw new Refusal('conteudo_revogado')
    }
  }
}

async function domainTargets(client: DatabaseClient, operation: string) {
  const { rows: [row] } = await client.query<{ escopo: unknown }>(
    'SELECT public.poc_revogacao_para_diario($1,$2) AS escopo', securityProof(['diario_midia', operation]))
  if (!row?.escopo) throw new Refusal('revogacao_nao_registrada')
  const scope = mediaRevocation(row.escopo)
  if (scope.alcance === 'utilizacao' || scope.chaves.length === 0) return { alvos: [], escopo: scope }
  const { rows } = await client.query<{ chave: string }>(`
    SELECT DISTINCT 'midias/' || (f.prova->>'sha256') ||
      CASE WHEN f.tipo='otimizado' AND m.tipo='video' THEN '.mp4' ELSE '.webp' END AS chave
    FROM midias_versoes v JOIN midias m ON m.id=v.midia_id
    CROSS JOIN LATERAL jsonb_each(v.arquivos) f(tipo,prova)
    WHERE f.tipo IN ('otimizado','poster') AND (m.uuid <> $1 OR ($2::uuid IS NOT NULL AND v.id <> $2))
      AND ('midias/' || (f.prova->>'sha256') ||
        CASE WHEN f.tipo='otimizado' AND m.tipo='video' THEN '.mp4' ELSE '.webp' END)=ANY($3)
  `, [scope.midia, scope.versao ?? null, scope.chaves])
  const shared = new Set(rows.map(row => row.chave))
  return { alvos: scope.chaves.filter(key => !shared.has(key)).sort(), escopo: scope }
}

async function prepareRelease(
  client: DatabaseClient,
  store: ReleaseStore,
  job: Job,
  previous: Pointer | undefined,
) {
  const started = performance.now()
  const intent = job.pedido
  let revoked = previous?.revogados ?? []
  let ancestors = previous ? [previous.ativa, ...previous.anteriores].slice(0, 3) : []
  let snapshot: Snapshot
  let approvals: Map<string, Approved> | undefined
  let targets: Awaited<ReturnType<typeof domainTargets>> | undefined
  if (intent.acao === 'restaurar') {
    const old = previous?.anteriores.find(ref => ref.id === intent.release)
    if (!old) throw new Refusal('restauracao_indisponivel')
    snapshot = await readSnapshot(store, old)
    await restoreAllowed(client, snapshot)
  } else {
    snapshot = previous ? await readSnapshot(store, previous.ativa) : emptySnapshot()
    if (intent.acao === 'revogar') {
      revoked = [...new Set([...revoked, intent.alvo])].sort()
      revoke(snapshot, intent.alvo)
      ancestors = []
    } else if (intent.acao === 'revogar_midia') {
      targets = await domainTargets(client, job.release)
      revoked = [...new Set([...revoked, ...targets.alvos])].sort()
      for (const target of targets.alvos) revoke(snapshot, target)
      if (targets.alvos.length) ancestors = []
    } else {
      approvals = await approvalSnapshot(client, intent.registros)
      await patchSnapshot(store, snapshot, intent.registros, revoked, approvals)
    }
  }
  snapshot.sedes.sort((a, b) => a.ordem - b.ordem || a.slug.localeCompare(b.slug))
  const media = validateSnapshot(snapshot, revoked)
  for (const key of media) {
    try {
      await store.verifyMedia(key)
    } catch (error) {
      if (missing(error)) throw new Refusal('midia_ausente')
      throw error
    }
  }
  const files = sections.map(section => [section, jsonBytes({
    versao: version, release: job.release, dados: snapshot[section],
  })] as const)
  const release: Release = {
    versao: version, ambiente: store.environment, id: job.release, sequencia: job.id,
    solicitadoEm: job.created_at.toISOString(),
    arquivos: Object.fromEntries(files.map(([key, bytes]) => [key, { checksum: hash(bytes), tamanho: bytes.length }])) as Release['arquivos'],
    midias: media,
  }
  const manifest = jsonBytes(release)
  if (manifest.length > maxPublicJSON || files.some(([, bytes]) => bytes.length > maxPublicJSON)) {
    throw new Refusal('release_grande')
  }
  const ref = { id: job.release, sequencia: job.id, checksum: hash(manifest) }
  const pointer = parsePointer({
    versao: version, ambiente: store.environment, ativa: ref, anteriores: ancestors, revogados: revoked, ativadaEm: new Date().toISOString(),
  }, store.environment)
  if (jsonBytes(pointer).length > maxPublicJSON) throw new Refusal('release_grande')
  parseRelease(manifest, ref, store.environment)
  const snapshotMs = Math.round(performance.now() - started)
  let jsonSize = manifest.length
  for (const [section, bytes] of files) {
    parseSection(section, bytes, release)
    jsonSize += bytes.length
    await store.putImmutable('releases', fileKey(job.release, section), bytes, 'application/json')
  }
  await store.putImmutable('releases', fileKey(job.release, 'manifest'), manifest, 'application/json')
  return { pointer, approvals, snapshot, targets, snapshotMs, jsonSize, jsonFiles: files.map(([key, bytes]) => [key, bytes.length]) }
}

export async function publishOnce(payload: Payload, environment = publicationEnvironment(), hooks: Hooks = {}) {
  if (environment !== publicationEnvironment()) throw new Error('Worker deve operar no ambiente configurado.')
  requireDirectConnection()
  const started = performance.now()
  const client = await mediaPool(payload).connect()
  let locked = false
  let disconnected: Error | undefined
  const lostConnection = (error: Error) => { disconnected = error }
  client.on('error', lostConnection)
  try {
    await assertOperational(client)
    if (await securitySuspended(client, environment)) return
    const { rows: [lock] } = await client.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock(502020, $1) AS acquired', [['dev', 'hml', 'prd'].indexOf(environment)],
    )
    locked = lock.acquired
    if (!locked) return
    const { rows: [job] } = await client.query<Job>(`
      WITH next AS (
        SELECT id, estado, expira FROM publicacoes
        WHERE ambiente = $1 AND estado IN ('pendente','processando')
        ORDER BY id LIMIT 1 FOR UPDATE
      )
      UPDATE publicacoes SET estado = 'processando', expira = now() + interval '2 minutes', tentativas = tentativas + 1
      FROM next WHERE publicacoes.id = next.id AND (next.estado = 'pendente' OR next.expira <= now())
      RETURNING publicacoes.*
    `, [environment])
    if (!job) return
    const store = new ReleaseStore(environment)
    let vault: RecoveryStorage | undefined
    const evidence = () => vault ??= new RecoveryStorage(environment)
    const settle = (current: NonNullable<Awaited<ReturnType<ReleaseStore['manifest']>>>, confirmed: boolean) =>
      revocationActions.has(job.pedido.acao) ? settleEvidence(evidence(), current, job.release, confirmed) : undefined
    const confirm = () => client.query(`
      UPDATE publicacoes SET estado = 'publicado', erro = null, expira = null, etag_em_ativacao = null, updated_at = now()
      WHERE id = $1 AND estado = 'processando' AND ambiente = $2
    `, [job.id, environment])
    let activating = false
    let reconciling = Boolean(job.etag_em_ativacao)
    try {
      let current = await store.manifest()
      if (current?.value.bloqueio) return { status: 'processando', operations: store.operations }
      if (!current || !current.value.linhagem || current.value.revisao === undefined) {
        await client.query("UPDATE publicacoes SET erro = 'incidente_manifesto' WHERE id = $1", [job.id])
        return { status: 'processando', reason: 'incidente_manifesto', operations: store.operations }
      }
      if (current.value.ativa?.id === job.release && current.value.ativa.sequencia === job.id) {
        await settle(current, true)
        await confirm()
        return { status: 'reconciliado', operations: store.operations }
      }
      if (job.etag_em_ativacao) {
        if (current.etag === job.etag_em_ativacao) {
          // Muda o ETag sem estender a janela de leitura ou trocar a release segura.
          await store.activate(jsonBytes({
            ...current.value, geracao: randomUUID(), revisao: current.value.revisao + 1,
          }), current.etag)
          current = await store.manifest()
          if (!current?.value.linhagem || current.value.revisao === undefined || current.value.bloqueio) {
            return { status: 'processando', operations: store.operations }
          }
          if (current.value.ativa?.id === job.release && current.value.ativa.sequencia === job.id) {
            await settle(current, true)
            await confirm()
            return { status: 'reconciliado', operations: store.operations }
          }
        }
        await settle(current, false)
        await client.query('UPDATE publicacoes SET etag_em_ativacao = null WHERE id = $1', [job.id])
        reconciling = false
      }
      if (current.value.ativa && current.value.ativa.sequencia >= job.id) throw new Refusal('release_obsoleta')
      await assertLatestEvidence(evidence(), current.value)
      const preflight = await publicationRefusal(client, job)
      if (preflight) throw new Refusal(preflight)
      const previous = current.value.ativa ? current.value : undefined
      const result = await prepareRelease(client, store, job, previous)
      const next: Pointer = {
        ...result.pointer, linhagem: current.value.linhagem, revisao: current.value.revisao + 1, geracao: randomUUID(),
      }
      if (previous?.diario) next.diario = previous.diario
      const target = job.pedido.acao === 'revogar' ? job.pedido.alvo : result.targets
      const journal = target ? await recordRevocation(next, previous, target) : undefined
      if (journal) next.diario = journal.digest
      await hooks.beforeActivate?.()
      await client.query('UPDATE publicacoes SET etag_em_ativacao = $2 WHERE id = $1', [job.id, current.etag])
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      try {
        await client.query('SELECT pg_advisory_xact_lock_shared(502052)')
        if (await securitySuspended(client, environment)) throw new Refusal('mudanca_seguranca_pendente')
        // Os bloqueios impedem mudanças de autorização até o fim da escrita condicional.
        const refusal = await publicationRefusal(client, job, { lock: true })
        if (refusal) throw new Refusal(refusal)
        if (job.pedido.acao === 'publicar') {
          const currentApprovals = await readApprovals(client, job.pedido.registros, true)
          if (JSON.stringify([...currentApprovals]) !== JSON.stringify([...(result.approvals ?? [])])) {
            throw new Refusal('midia_alterada')
          }
        }
        if (job.pedido.acao === 'restaurar') await restoreAllowed(client, result.snapshot)
        if (result.targets && JSON.stringify((await domainTargets(client, job.release)).alvos) !==
          JSON.stringify(result.targets.alvos)) throw new Refusal('alcance_revogacao_alterado')
        activating = true
        if (journal) {
          await reserveEvidence(evidence(), next, current)
          await client.query('SELECT 1')
        }
        await store.activate(jsonBytes({ ...next, ativadaEm: new Date().toISOString() }), current.etag)
        if (disconnected) return { status: 'processando', operations: store.operations }
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
      await hooks.afterActivate?.()
      if (journal) {
        const confirmed = await store.manifest()
        if (!confirmed) throw new Refusal('incidente_manifesto')
        await settle(confirmed, true)
      }
      await confirm()
      return {
        status: 'publicado', snapshotMs: result.snapshotMs, elapsedMs: Math.round(performance.now() - started),
        jsonSize: result.jsonSize, jsonFiles: result.jsonFiles, operations: store.operations, reused: store.reused,
        rssKiB: process.resourceUsage().maxRSS,
        ...(journal ? { journalOperations: journal.operations + (vault?.operations ?? 0), journalBytes: journal.bytes } : {}),
      }
    } catch (error) {
      if (disconnected || reconciling || (activating && (revocationActions.has(job.pedido.acao) ||
        !(error instanceof Error && ['PreconditionFailed', 'ConditionalRequestConflict'].includes(error.name))))) {
        return { status: 'processando', operations: store.operations }
      }
      const reason = activating ? 'conflito_manifesto' : error instanceof Refusal ? error.message : 'preparacao'
      await client.query(`
        UPDATE publicacoes SET estado = 'falhou', erro = $2, expira = null, etag_em_ativacao = null, updated_at = now()
        WHERE id = $1 AND estado = 'processando' AND ambiente = $3
      `, [job.id, reason, environment])
      return { status: 'falhou', reason, operations: store.operations }
    } finally {
      vault?.close()
    }
  } finally {
    try {
      if (locked && !disconnected) await client.query('SELECT pg_advisory_unlock(502020, $1)', [['dev', 'hml', 'prd'].indexOf(environment)])
    } finally {
      client.off('error', lostConnection)
      client.release(disconnected)
    }
  }
}
