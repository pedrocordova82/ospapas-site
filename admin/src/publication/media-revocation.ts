import { checkPhysical, mediaIdentity, ObjectIntegrityError } from '../media/objects.ts'
import type { DatabaseClient } from '../security/database.ts'
import { securityProof } from '../security/database-proof.ts'
import { RecoveryStorage } from '../security/recovery-storage.ts'
import { mediaRevocation, type MediaRevocation } from '../media/uses.ts'
import { idPattern, jsonBytes, mediaPattern, plain, sections, type ReleaseRef, type Rows, type Section, type Snapshot } from './contract.ts'
import { stableID } from './projection.ts'
import { readSnapshot } from './releases.ts'
import { missing, type ReleaseStore } from './store.ts'

type Slot = 'capa' | 'video' | 'poster'
export type Origin = { midia: string; versao: string; chave: string }
export type Origins = Record<string, Origin>
type ReleaseMedia = { snapshot: Snapshot; origins: Origins }
type Reference = { section: Section; row: Rows[Section]; slot: Slot; key: string; origin?: Origin }
type Scope = MediaRevocation & {
  regional?: string | null
  derivados: { midia: string; versao: string }[]
}
export type RevocationEffects = { referencias: number; retidas: number; inconclusiva: boolean; pendentes: string[] }

const sectionByEntity: Record<string, Section> = {
  regionais: 'sedes', diretoria: 'diretoria', membros: 'membros', agenda: 'agenda', eventos: 'eventos',
}
export const originID = (section: Section, record: string, slot: Slot) => `${section}:${record}:${slot}`
const originsKey = (ref: ReleaseRef) => `origens/releases/${ref.id}/${ref.checksum}`

function references({ snapshot, origins }: ReleaseMedia) {
  const result: Reference[] = []
  for (const section of sections) {
    for (const row of snapshot[section]) {
      const add = (slot: Slot, key: string) => result.push({ section, row, slot, key, origin: origins[originID(section, row.id, slot)] })
      if ('capa' in row && row.capa) add('capa', row.capa.arquivo)
      if ('video' in row && row.video) {
        add('video', row.video.arquivo)
        add('poster', row.video.poster.arquivo)
      }
    }
  }
  return result
}

export async function loadReleaseMedia(store: ReleaseStore, vault: RecoveryStorage, ref: ReleaseRef): Promise<ReleaseMedia> {
  const snapshot = await readSnapshot(store, ref)
  let bytes: Buffer
  try {
    bytes = await vault.get(originsKey(ref))
  } catch (error) {
    if (missing(error)) return { snapshot, origins: {} }
    throw error
  }
  const parsed: unknown = JSON.parse(bytes.toString())
  if (!plain(parsed)) throw new Error('Origens de mídia da release inválidas.')
  const slots = new Map(references({ snapshot, origins: {} }).map(ref => [originID(ref.section, ref.row.id, ref.slot), ref.key]))
  for (const [id, origin] of Object.entries(parsed)) {
    if (!plain(origin) || Object.keys(origin).length !== 3 || typeof origin.midia !== 'string' || !idPattern.test(origin.midia) ||
        typeof origin.versao !== 'string' || !idPattern.test(origin.versao) ||
        typeof origin.chave !== 'string' || !mediaPattern.test(origin.chave) || slots.get(id) !== origin.chave) {
      throw new Error('Origem de mídia incompatível com a release.')
    }
  }
  return { snapshot, origins: parsed as Origins }
}

export async function storeOrigins(vault: RecoveryStorage, ref: ReleaseRef, release: ReleaseMedia) {
  const origins: Origins = {}
  for (const entry of references(release)) {
    if (entry.origin?.chave === entry.key) origins[originID(entry.section, entry.row.id, entry.slot)] = entry.origin
  }
  await vault.put(originsKey(ref), jsonBytes(origins), true)
}

function contextual(scope: Scope, ref: Reference) {
  const section = sectionByEntity[scope.entidade ?? '']
  return section === ref.section && scope.registro !== undefined && ref.row.id === stableID(section, scope.registro) &&
    (scope.contexto === ref.slot || (scope.contexto === 'foto' && ref.slot === 'capa'))
}

function applies(scope: Scope, ref: Reference) {
  if (scope.alcance === 'utilizacao' && !contextual(scope, ref)) return
  if (ref.origin) {
    if ((ref.origin.midia === scope.midia && (scope.alcance !== 'versao' || scope.versao === ref.origin.versao)) ||
        scope.derivados.some(derived => derived.midia === ref.origin!.midia && derived.versao === ref.origin!.versao)) {
      return 'revogada'
    }
    return
  }
  if (scope.chaves.includes(ref.key)) return 'origem_inconclusiva'
  if (scope.chaves.length === 0) {
    const regional = ref.section === 'sedes' ? ref.row.id : ref.row.regional
    if (scope.alcance === 'utilizacao' || scope.regional === undefined || regional === scope.regional) return 'origem_inconclusiva'
  }
}

async function blockers(client: DatabaseClient) {
  const { rows } = await client.query<{ id: string; escopo: unknown; regional: number | null; existe: boolean; derivados: Scope['derivados'] }>(`
    SELECT r.id,r.escopo,m.regional_id AS regional,m.id IS NOT NULL AS existe,
      coalesce((SELECT jsonb_agg(jsonb_build_object('midia',n.uuid,'versao',l.versao_nacional))
        FROM midias_reaproveitamentos l JOIN midias n ON n.id=l.nacional_id WHERE l.regional_id=m.id
        AND (r.escopo->>'alcance'='ativo' OR
          (r.escopo->>'alcance'='versao' AND r.escopo->>'versao'=l.versao_regional::text))), '[]') AS derivados
    FROM midias_revogacoes r
    LEFT JOIN midias m ON m.uuid=r.escopo->>'midia' ORDER BY r.id
  `)
  return rows.map(row => ({ id: row.id, scope: { ...mediaRevocation(row.escopo),
    derivados: row.derivados, regional: row.existe ? row.regional ? stableID('sedes', row.regional) : null : undefined } }))
}

const states = (scopes: Scope[], ref: Reference) => scopes.map(scope => applies(scope, ref))
export async function snapshotMediaIssue(client: DatabaseClient, release: ReleaseMedia) {
  const scopes = (await blockers(client)).map(row => row.scope)
  const all = references(release)
  if (all.some(ref => states(scopes, ref).includes('revogada'))) return 'conteudo_revogado'
  if (all.some(ref => states(scopes, ref).includes('origem_inconclusiva'))) return 'origem_revogacao_inconclusiva'
  const versions = [...new Set(all.flatMap(ref => ref.origin ? [ref.origin.versao] : []))]
  const { rows } = await client.query<{ arquivos: import('../media/versions.ts').MediaFiles }>(`
    SELECT arquivos FROM midias_versoes WHERE id=ANY($1::uuid[])
  `, [versions])
  const checks = new Map(rows.flatMap(row => Object.values(row.arquivos)).map(proof => [proof.chave, proof]))
  try {
    const identities = new Set<string>()
    for (const proof of checks.values()) {
      const identity = await mediaIdentity(client, proof.chave)
      if (!identity || identities.has(identity.id)) continue
      await checkPhysical(identity, proof)
      identities.add(identity.id)
    }
  } catch (error) {
    if (error instanceof ObjectIntegrityError) return 'midia_invalida'
    throw error
  }
}

async function authorizedKeys(client: DatabaseClient, keys: string[]) {
  const { rows } = await client.query<{ chave: string }>(`
    SELECT DISTINCT f.chave FROM midias_uso_atual u
    JOIN midias m ON m.id=u.midia_id
    JOIN midias_versoes v ON v.id=u.versao
    LEFT JOIN midias_versoes p ON p.id=u.poster_versao
    CROSS JOIN LATERAL public.poc_estado_uso_midia(u.id,'site_institucional') a
    CROSS JOIN LATERAL (VALUES
      ('midias/' || (v.arquivos->'otimizado'->>'sha256') || CASE WHEN m.tipo='video' THEN '.mp4' ELSE '.webp' END),
      ('midias/' || (v.arquivos->'poster'->>'sha256') || '.webp'),
      ('midias/' || (p.arquivos->'otimizado'->>'sha256') || '.webp')
    ) f(chave)
    WHERE a.estado='vigente' AND f.chave=ANY($1)
  `, [keys])
  return new Set(rows.map(row => row.chave))
}

export async function domainTargets(client: DatabaseClient, operation: string, active: ReleaseMedia,
  retained: { ref: ReleaseRef; media: ReleaseMedia }[], alreadyDenied: string[]) {
  const { rows: [row] } = await client.query<{ escopo: unknown }>(
    'SELECT public.poc_revogacao_para_diario($1,$2) AS escopo', securityProof(['diario_midia', operation]))
  if (!row?.escopo) throw new Error('Revogação sem registro durável.')
  const escopo = mediaRevocation(row.escopo)
  const registered = await blockers(client)
  const target = registered.find(row => row.id === operation)?.scope
  if (!target) throw new Error('Revogação sem registro durável.')
  const cumulative = registered.map(row => row.scope)
  const all = [...references(active), ...retained.flatMap(item => references(item.media))]
  const keys = new Set(escopo.chaves)
  const byKey = new Map<string, Reference[]>()
  for (const ref of all) {
    if (!keys.has(ref.key)) continue
    const group = byKey.get(ref.key)
    if (group) group.push(ref)
    else byKey.set(ref.key, [ref])
  }
  const relevant = all.filter(ref => applies(target, ref) || keys.has(ref.key))
  const inconclusiva = relevant.some(ref => !ref.origin && (applies(target, ref) === 'origem_inconclusiva' ||
    (escopo.alcance !== 'utilizacao' && keys.has(ref.key))))
  const eligible = escopo.alcance === 'utilizacao' ? new Set<string>() : await authorizedKeys(client, escopo.chaves)
  // Uma referência histórica sem origem é preservada, inclusive se todos os titulares conhecidos já foram revogados.
  const alvos = escopo.alcance === 'utilizacao' ? [] : escopo.chaves.filter(key => !eligible.has(key) &&
    (byKey.get(key) ?? []).every(ref => ref.origin && states(cumulative, ref).includes('revogada'))).sort()
  const denied = new Set([...alreadyDenied, ...alvos])
  const activeRemovals = references(active).filter(ref => applies(target, ref) === 'revogada' ||
    (denied.has(ref.key) && states(cumulative, ref).includes('revogada')))
  const removed = new Set(activeRemovals.map(ref => originID(ref.section, ref.row.id, ref.slot === 'poster' ? 'video' : ref.slot)))
  const earlier = retained.filter(item => references(item.media).every(ref =>
    applies(target, ref) !== 'revogada' && !denied.has(ref.key))).map(item => item.ref)
  const efeitos: RevocationEffects = { referencias: removed.size, retidas: retained.length - earlier.length,
    inconclusiva, pendentes: escopo.alcance === 'utilizacao' ? [] : escopo.chaves.filter(key => !denied.has(key)).sort() }
  return { alvos, escopo, dominio: operation, efeitos, earlier, removed: [...removed].sort() }
}

export function removeContext(media: ReleaseMedia, removed: string[]) {
  const denied = new Set(removed)
  for (const ref of references(media)) {
    if (ref.slot === 'poster' || !denied.has(originID(ref.section, ref.row.id, ref.slot))) continue
    if (ref.slot === 'capa' && 'capa' in ref.row) delete ref.row.capa
    if (ref.slot === 'video' && 'video' in ref.row) delete ref.row.video
  }
}
