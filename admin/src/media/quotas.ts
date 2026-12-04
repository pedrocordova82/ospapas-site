import { randomUUID } from 'node:crypto'
import { APIError, type Endpoint, type PayloadRequest } from 'payload'
import { actor, deny, relationID } from '../access/policies.ts'
import { galleryLimit } from '../domain/activities.ts'
import { publicationEnvironment } from '../publication/store.ts'
import { checkUnit, lockOperator } from '../security/controls.ts'
import { securitySuspended } from '../security/coordination.ts'
import { assertOperational, type DatabaseClient } from '../security/database.ts'
import { securityProof } from '../security/database-proof.ts'
import { limits, mediaPool } from './model.ts'
import { limitsVideo } from './processing.ts'

type Allocation = { unidade: number; bytes: number }
type Distribution = { global: number; nacional: number; unidades: Allocation[] }
type Policy = { revisao: string; regime: 'compartilhado' | 'distribuido'; global: number; nacional: number | null; unidades: Allocation[] }
type Usage = {
  regional: number | null; ativa?: boolean; utilizados: number; reservados: number
  inconclusos: number; inconsistente: boolean; cota: number
}

const headers = { 'Cache-Control': 'private, no-store' }

function distribution(value: unknown): Distribution {
  const number = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 2147483647
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new APIError('Distribuição inválida.', 400)
  const { global, nacional, unidades, ...extra } = value as Record<string, unknown>
  if (!number(global) || !number(nacional) || !Array.isArray(unidades) || Object.keys(extra).length) {
    throw new APIError('Informe a cota global, nacional e a lista de cotas das unidades em bytes inteiros.', 400)
  }
  const seen = new Set<number>()
  return { global, nacional, unidades: unidades.map((unit: unknown) => {
    if (!unit || typeof unit !== 'object' || Array.isArray(unit)) throw new APIError('Cota de unidade inválida.', 400)
    const { unidade, bytes, ...fields } = unit as Record<string, unknown>
    if (!number(unidade) || !unidade || !number(bytes) || seen.has(unidade) || Object.keys(fields).length) {
      throw new APIError('Informe unidades distintas e cotas em bytes inteiros.', 400)
    }
    seen.add(unidade)
    return { unidade, bytes }
  }) }
}

export function capacityConflict(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return
  if ('code' in error && error.code === 'P0409' && 'message' in error && typeof error.message === 'string') return error.message
  if ('cause' in error) return capacityConflict(error.cause)
}

export async function mediaTransaction<T>(req: PayloadRequest, work: (client: DatabaseClient) => Promise<T>) {
  const client = await mediaPool(req.payload).connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    await assertOperational(client)
    await lockOperator(client, req)
    const user = req.user as { id?: unknown; _sid?: unknown } | null
    if (typeof user?._sid !== 'string' || !(await client.query(`
      SELECT id FROM users_sessions WHERE id=$1 AND _parent_id=$2 AND expires_at>clock_timestamp() FOR SHARE
    `, [user._sid, user.id])).rowCount) deny('Sessão administrativa indisponível.')
    if (await securitySuspended(client, publicationEnvironment())) {
      throw new APIError('Mudança de segurança pendente de reconciliação.', 503)
    }
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

export async function markUpload(client: DatabaseClient, account: number, id: number, attempt: string, action: 'iniciar' | 'encerrar') {
  const { rows: [row] } = await client.query<{ ok: boolean }>(`
    SELECT public.poc_estado_envio_cota($1,$2) AS ok
  `, await quotaProof(client, 'cota_envio', account, id, attempt, action))
  return row?.ok === true
}

export async function settleUpload(client: DatabaseClient, account: number, id: number, attempt: string) {
  await client.query('BEGIN')
  try {
    await markUpload(client, account, id, attempt, 'encerrar')
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
}

async function quotaProof(client: DatabaseClient, operation: 'cota_politica' | 'cota_envio', account: number, ...args: unknown[]) {
  const { rows: [row] } = await client.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid')
  return securityProof([operation, row.xid, account, ...args])
}

const technical = {
  fotoBytes: limits.imagem, imagemPixels: limits.imagePixels, videoBytes: limits.video, videoSegundos: limits.videoSeconds,
  videoQuadrosPorSegundo: limitsVideo.fps, videoMaiorEixo: limitsVideo.axis, videoArea: limitsVideo.area, galeriaItens: galleryLimit,
  reservasPorMinuto: limits.requestsPerMinute, reservaMinutos: limits.uploadMinutes, tentativas: limits.attempts,
  tetoPorAmbito: limits.regional, tetoGlobal: limits.global, orcamentoMensalReais: 50,
}

const readSettings: Endpoint['handler'] = async req => {
  const user = actor(req)
  if (user?.perfil !== 'geral') deny()
  const policy = await mediaTransaction(req, async client => {
    const { rows: [row] } = await client.query<{ politica: Policy }>('SELECT public.poc_politica_cotas_json() AS politica')
    if (!row.politica) throw new APIError('Política de cotas indisponível.', 503)
    return row.politica
  })
  return Response.json({
    catalogos: ['patentes', 'categoriasAtividades', 'tiposFilantropia'],
    tecnicos: technical,
    cotas: {
      ...policy, naoDistribuida: policy.nacional === null ? null
        : policy.global - policy.nacional - policy.unidades.reduce((total, unit) => total + unit.bytes, 0),
    },
  }, { headers })
}

function writeSettings(validateOnly: boolean): Endpoint['handler'] {
  return async req => {
    const user = actor(req)
    if (user?.perfil !== 'geral') deny()
    const match = req.headers.get('if-match')
    if (match === null) throw new APIError('Envie a revisão consultada de cotas em If-Match.', 428)
    if (!/^"[1-9][0-9]{0,18}"$/.test(match)) throw new APIError('Revisão de cotas inválida.', 400)
    const input = distribution(await req.json?.().catch(() => undefined))
    const result = await mediaTransaction(req, async client => {
      const { rows: [row] } = await client.query('SELECT public.poc_alterar_cotas($1,$2) AS resultado',
        await quotaProof(client, 'cota_politica', Number(user.id), publicationEnvironment(), match.slice(1, -1),
          input, validateOnly, randomUUID()))
      if (!row.resultado) throw new APIError('Alteração de cotas indisponível.', 409)
      return row.resultado
    })
    return Response.json(result, { headers })
  }
}

export const quotaEndpoints: Endpoint[] = [
  { path: '/configuracoes', method: 'get', handler: readSettings },
  { path: '/configuracoes/cotas/validar', method: 'post', handler: writeSettings(true) },
  { path: '/configuracoes/cotas', method: 'put', handler: writeSettings(false) },
]

export function capacityIndicator(usage: Usage) {
  const { cota, utilizados, reservados, inconclusos } = usage
  const comprometidos = utilizados + reservados
  const unknown = usage.inconsistente || !Number.isSafeInteger(comprometidos) || comprometidos < 0
  const percentual = unknown || cota === 0 ? null : comprometidos * 100 / cota
  const estado = unknown ? 'indeterminado' : percentual === null ? 'limite_atingido'
    : percentual <= 70 ? 'normal' : percentual < 85 ? 'preventivo' : percentual < 95 ? 'alerta'
    : percentual < 100 ? 'critico' : 'limite_atingido'
  return {
    ...usage, comprometidos: unknown ? null : comprometidos, disponivel: unknown ? null : Math.max(0, cota - comprometidos),
    percentual, estado, medicao: unknown ? 'desconhecida' : inconclusos ? 'incompleta' : 'confirmada',
  }
}

const usageQuery = `
  WITH uso AS (
    SELECT regional_id,coalesce(sum(tamanho) FILTER (WHERE utilizada),0) AS utilizados,
      coalesce(sum(tamanho) FILTER (WHERE reservada),0) AS reservados,
      coalesce(sum(tamanho) FILTER (WHERE inconclusa),0) AS inconclusos,
      bool_or(inconsistente) AS inconsistente
    FROM midias_cota_exp WHERE (reservada OR utilizada) AND ($1::integer IS NULL OR regional_id=$1)
    GROUP BY regional_id
  ), ambitos AS (
    SELECT id AS regional,ativo AS ativa FROM regionais WHERE $1::integer IS NULL OR id=$1
    UNION ALL SELECT NULL,true WHERE $1 IS NULL
  )
  SELECT p.nacional IS NULL AS compartilhado,p.global,
    coalesce(json_agg(x ORDER BY x.regional NULLS FIRST),'[]'::json) AS logico
  FROM midias_politica_cotas p
  CROSS JOIN LATERAL (
    SELECT a.regional,a.ativa,
      CASE WHEN p.nacional IS NULL THEN 268435456
        WHEN a.regional IS NULL THEN p.nacional ELSE coalesce(c.bytes,0) END AS cota,
      coalesce(u.utilizados,0) AS utilizados, coalesce(u.reservados,0) AS reservados,
      coalesce(u.inconclusos,0) AS inconclusos,coalesce(u.inconsistente,false) AS inconsistente
    FROM ambitos a LEFT JOIN uso u ON u.regional_id IS NOT DISTINCT FROM a.regional
    LEFT JOIN midias_cotas_unidades c ON c.unidade=a.regional
  ) x WHERE p.id=1 GROUP BY p.id
`

const physicalQuery = `
  WITH versions AS (
    SELECT v.id,f.key AS papel,(f.value->>'tamanho')::bigint AS bytes,f.value->>'chave' AS chave
    FROM midias_versoes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f
    WHERE NOT (f.key='miniatura' AND f.value=v.arquivos->'poster')
  ), physical AS (
    SELECT o.id,o.tamanho,count(DISTINCT b.midia_id) AS ativos,bool_or(v.id IS NOT NULL) AS retida
    FROM midias_objetos o LEFT JOIN midias_objetos_vinculos b ON b.objeto_id=o.id
    LEFT JOIN versions v ON v.chave=b.chave_logica GROUP BY o.id
  )
  SELECT (SELECT json_build_object('retidos',coalesce(sum(bytes),0),
    'derivados',coalesce(sum(bytes) FILTER (WHERE papel<>'origem'),0)) FROM versions) AS versoes,
    (SELECT json_build_object('objetos',count(*),'bytes',coalesce(sum(tamanho),0),
      'compartilhados',coalesce(sum(tamanho) FILTER (WHERE ativos>1),0),
      'foraDeVersoes',coalesce(sum(tamanho) FILTER (WHERE NOT retida),0),'medicao','inventario_registrado') FROM physical) AS fisico
`

export const mediaConsumption: Endpoint['handler'] = async req => {
  const user = actor(req)
  if (!user) deny()
  await checkUnit(req, user)
  const scope = user.perfil === 'regional' ? relationID(user.regional) : null
  if (scope === undefined) deny()
  const result = await mediaTransaction(req, async client => {
    const { rows: [row] } = await client.query<{ compartilhado: boolean; global: number; logico: Usage[] }>(usageQuery, [scope])
    if (!row) throw new APIError('Consumo indisponível.', 503)
    const logico = row.logico.map(capacityIndicator)
    const regime = row.compartilhado ? 'compartilhado' : 'distribuido'
    if (scope !== null) return { regime, logico }
    const total = row.logico.reduce((sum, item) => ({
      ...sum, utilizados: sum.utilizados + item.utilizados, reservados: sum.reservados + item.reservados,
      inconclusos: sum.inconclusos + item.inconclusos, inconsistente: sum.inconsistente || item.inconsistente,
    }), { regional: null, cota: row.global, utilizados: 0, reservados: 0, inconclusos: 0, inconsistente: false })
    const { rows: [physical] } = await client.query(physicalQuery)
    return { regime, logico, global: capacityIndicator(total), ...physical,
      temporarios: { bytes: null, medicao: 'desconhecida' } }
  })
  return Response.json(result, { headers })
}
