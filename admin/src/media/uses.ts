import { randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { APIError, type PayloadRequest } from 'payload'
import { actor, deny, relationID } from '../access/policies.ts'
import { idPattern, mediaPattern, plain } from '../publication/contract.ts'
import { securityProof } from '../security/database-proof.ts'
import { coordinatePayload } from '../security/coordination.ts'
import { session } from '../security/database.ts'

type Scope = 'ativo' | 'versao' | 'utilizacao'
export type RevocationInput = { alcance: Scope; midia: string; versao?: string; uso?: string; motivo: string; evidencia?: string }
export type MediaRevocation = Omit<RevocationInput, 'evidencia'> & {
  operador: number; data: string; chaves: string[]
  entidade?: string; registro?: number; contexto?: string; referenciaEvidencia?: string
}

export const useID = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value)
const evidence = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value)

function selector(row: Record<string, unknown>) {
  return ['ativo','versao','utilizacao'].includes(String(row.alcance)) && useID(row.midia) &&
    (row.alcance === 'versao' ? useID(row.versao) && row.uso === undefined
      : row.versao === undefined && (row.alcance === 'utilizacao' ? useID(row.uso) : row.uso === undefined)) &&
    typeof row.motivo === 'string' && row.motivo.trim().length > 0 && row.motivo.length <= 240
}

export function revocationInput(row: Record<string, unknown>): RevocationInput {
  if (!selector(row) || (row.evidencia !== undefined && !evidence(row.evidencia))) {
    throw new APIError('Informe alcance, alvo e motivo válidos para revogar.', 400)
  }
  const { alcance, midia, versao, uso, motivo, evidencia } = row as RevocationInput
  return { alcance, midia, versao, uso, motivo: motivo.trim(), evidencia }
}

export function mediaRevocation(value: unknown): MediaRevocation {
  if (!plain(value) || !selector(value) || !Array.isArray(value.chaves) ||
      value.chaves.length > 10_000 || value.chaves.some(key => typeof key !== 'string' || !mediaPattern.test(key)) ||
      !relationID(value.operador) || typeof value.data !== 'string' || !Number.isFinite(Date.parse(value.data)) ||
      (value.referenciaEvidencia !== undefined && !evidence(value.referenciaEvidencia)) ||
      (value.alcance === 'utilizacao' && (!relationID(value.registro) ||
        !['regionais','membros','diretoria','agenda','eventos','filantropia'].includes(String(value.entidade)) ||
        !['foto','capa','video','galeria'].includes(String(value.contexto))))) {
    throw new Error('Revogação de mídia incompatível.')
  }
  return value as unknown as MediaRevocation
}

async function signedMutation(req: PayloadRequest, action: 'autorizar_midia' | 'revogar_midia', fields: unknown[]) {
  const transaction = await session(req)
  const operator = relationID(actor(req)?.id)
  if (!transaction || !operator) deny()
  const { rows: [identity] } = await transaction.execute(sql`SELECT pg_current_xact_id()::text AS xid`)
  return securityProof([action, String(identity.xid), operator, ...fields])
}

export async function grantUse(req: PayloadRequest, use: string, purpose: string, proof?: string, reuse = false) {
  const transaction = await session(req)
  if (!transaction) deny()
  const [message, signature] = await signedMutation(req, 'autorizar_midia',
    [use, purpose, proof, randomUUID(), reuse ? 'reutilizar' : 'nova'])
  const { rows: [result] } = await transaction.execute(sql`
    SELECT public.poc_autorizar_uso_midia(${message},${signature}) AS autorizacao
  `)
  if (!useID(result?.autorizacao)) throw new APIError('A utilização não pode ser autorizada no estado atual.', 409)
  return result.autorizacao
}

export async function registerMediaRevocation(req: PayloadRequest, id: string, input: RevocationInput) {
  const transaction = await session(req)
  if (!transaction || actor(req)?.perfil !== 'geral') deny()
  const { evidencia, ...target } = input
  let reference = {}
  if (input.alcance === 'utilizacao') {
    const { rows: [use] } = await transaction.execute(sql`
      SELECT entidade,registro,contexto FROM midias_utilizacoes WHERE id=${input.uso}
    `)
    if (!use) throw new APIError('Utilização indisponível.', 404)
    if (use.entidade === 'filantropia' && !evidencia) throw new APIError('Informe a referência interna de evidência.', 400)
    reference = use
  }
  const scope = { ...target, ...reference, operador: relationID(actor(req)?.id) }
  const { rows: [active] } = await transaction.execute(sql`
    SELECT id FROM midias_revogacoes WHERE escopo->>'alcance'=${input.alcance} AND escopo->>'midia'=${input.midia}
      AND escopo->>'versao' IS NOT DISTINCT FROM ${input.versao ?? null}::text
      AND escopo->>'uso' IS NOT DISTINCT FROM ${input.uso ?? null}::text LIMIT 1
  `)
  if (active) return String(active.id)
  const { rows: [media] } = await transaction.execute(sql`SELECT id FROM midias WHERE uuid=${input.midia}`)
  const mediaID = relationID(media?.id)
  if (!mediaID) throw new APIError('Mídia indisponível.', 404)
  await coordinatePayload(req, { entidade: 'midias', registro: mediaID })
  const [message, signature] = await signedMutation(req, 'revogar_midia', [id, scope, evidencia])
  const { rows: [result] } = await transaction.execute(sql`
    SELECT public.poc_registrar_revogacao_midia(${message},${signature}) AS registrada
  `)
  if (result?.registrada !== true) throw new APIError('Alvo incompatível ou revogação pendente.', 409)
  return id
}

export async function mediaUseIssue(req: PayloadRequest, ref: {
  entidade: string; registro: unknown; contexto: string; midia: number; item?: unknown; poster?: number
}, requireGrant = false) {
  const transaction = await session(req)
  if (!transaction) throw new APIError('Validação exige transação.', 409)
  const { rows: [state] } = await transaction.execute(sql`
    SELECT public.poc_uso_midia_impedido(u.id,m.uuid::uuid,m.versao_atual,p.uuid::uuid,
      CASE WHEN ${ref.poster ?? null}::integer IS NULL THEN v.poster_versao_id ELSE p.versao_atual END,
      ${ref.entidade},${relationID(ref.registro) ?? null},${ref.contexto},coalesce(u.vinculada_em,clock_timestamp())) AS impedida,
      a.estado
    FROM midias m LEFT JOIN midias_versoes v ON v.id=m.versao_atual
    LEFT JOIN midias p ON p.id=coalesce(${ref.poster ?? null}::integer,v.poster_midia_id,m.posterior::integer)
    LEFT JOIN midias_utilizacoes u ON u.entidade=${ref.entidade}
      AND u.registro=${relationID(ref.registro) ?? null} AND u.contexto=${ref.contexto}
      AND u.item=${typeof ref.item === 'string' ? ref.item : ''}
    LEFT JOIN LATERAL public.poc_estado_uso_midia(u.id,'site_institucional') a ON u.ativa AND u.midia_id=m.id
    WHERE m.id=${ref.midia}
  `)
  if (state?.impedida || state?.estado === 'revogada') return 'A mídia ou a utilização está sob revogação de segurança.'
  if (requireGrant && state?.estado !== 'vigente') return 'Confirme a autorização durável de divulgação desta utilização.'
}
