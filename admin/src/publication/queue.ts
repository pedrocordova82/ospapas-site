import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { randomUUID } from 'node:crypto'
import { APIError, type CollectionConfig, type PayloadRequest, type Where } from 'payload'
import { actor, deny, relationID } from '../access/policies.ts'
import { registerMediaRevocation, revocationInput } from '../media/uses.ts'
import { mediaPool } from '../media/model.ts'
import { publicationRefusal, type PublicationRequest } from './authorization.ts'
import { hash, hashPattern, idPattern, isSection, mediaPattern, plain } from './contract.ts'
import { capture, type Intent, type Selection } from './projection.ts'
import { publicationEnvironment, ReleaseStore } from './store.ts'
import { readRevocations } from './journal.ts'
import { verifyEvidence } from './evidence.ts'
import { RecoveryStorage } from '../security/recovery-storage.ts'
import { assertOperational } from '../security/database.ts'
import { securityProof } from '../security/database-proof.ts'
import { securitySuspended } from '../security/coordination.ts'
import { auditContext, checkUnit } from '../security/controls.ts'

const enqueue = Symbol('publicação autorizada')

export const publicacoes: CollectionConfig = {
  slug: 'publicacoes',
  labels: { singular: 'Publicação experimental', plural: 'Publicações experimentais' },
  admin: { useAsTitle: 'release' },
  access: {
    read: ({ req }): false | Where => {
      const user = actor(req)
      if (!user) return false
      const ambiente = { equals: publicationEnvironment() }
      return user.perfil === 'geral' ? { ambiente } : { ambiente, operador: { equals: user.id } }
    },
    create: ({ req }) => Boolean(actor(req)) && req.context.publication === enqueue,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'chave', type: 'text', unique: true, required: true },
    { name: 'assinatura', type: 'text', required: true },
    { name: 'release', type: 'text', unique: true, required: true },
    { name: 'ambiente', type: 'text', required: true, index: true },
    { name: 'operador', type: 'number', required: true, index: true },
    { name: 'escopo', type: 'number', access: { read: () => false } },
    { name: 'etagEmAtivacao', type: 'text', access: { read: () => false } },
    { name: 'estado', type: 'text', required: true, index: true },
    { name: 'pedido', type: 'json', required: true, access: { read: () => false } },
    { name: 'tentativas', type: 'number', defaultValue: 0, required: true },
    { name: 'expira', type: 'date' },
    { name: 'erro', type: 'text' },
  ],
  endpoints: [
    { method: 'post', path: '/solicitar', handler: requestPublication },
    { method: 'get', path: '/:id/revogacao-midia', handler: revocationStatus },
    { method: 'post', path: '/:id/repetir', handler: retry },
  ],
}

async function readJSON(req: PayloadRequest) {
  const reader = req.body?.getReader()
  if (!reader) throw new APIError('Solicitação vazia.', 400)
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > 8192) {
        await reader.cancel()
        throw new APIError('Solicitação excede o limite.', 413)
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString())
    if (plain(value)) return value
  } catch {
    // A API devolve uma mensagem estável para corpos inválidos.
  }
  throw new APIError('Solicitação inválida.', 400)
}

function selections(input: unknown): Selection[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 30) {
    throw new APIError('Selecione de um a trinta registros.', 400)
  }
  const seen = new Set<string>()
  return input.map(item => {
    if (!plain(item) || Object.keys(item).length !== 2 || !isSection(item.colecao) ||
        typeof item.id !== 'number' || !relationID(item.id)) throw new APIError('Seleção inválida.', 400)
    const key = `${item.colecao}:${item.id}`
    if (seen.has(key)) throw new APIError('Registro repetido.', 400)
    seen.add(key)
    return { colecao: item.colecao, id: item.id }
  })
}

async function requestPublication(req: PayloadRequest) {
  const user = actor(req)
  if (!user) deny()
  await checkUnit(req, user)
  const key = req.headers.get('idempotency-key') ?? ''
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) throw new APIError('Chave de idempotência inválida.', 400)
  const input = await readJSON(req)
  const ambiente = publicationEnvironment()
  if (input.ambiente !== ambiente) deny('O destino deve ser o ambiente desta instância.')
  const acao = input.acao
  if (!['publicar', 'restaurar', 'revogar', 'revogar_midia'].includes(String(acao))) throw new APIError('Ação inválida.', 400)
  const parameter = acao === 'publicar' ? 'registros' : acao === 'restaurar' ? 'release' : 'alvo'
  const parameters = acao === 'revogar_midia' ? ['alcance','midia','versao','uso','motivo','evidencia'] : [parameter]
  if (Object.keys(input).some(field => !['acao', 'ambiente', ...parameters].includes(field))) {
    throw new APIError('Parâmetro de publicação não permitido.', 400)
  }
  if (acao !== 'publicar' && user.perfil !== 'geral') deny()

  const chosen = acao === 'publicar' ? selections(input.registros) : []
  const release = typeof input.release === 'string' ? input.release : ''
  const alvo = typeof input.alvo === 'string' ? input.alvo : ''
  if (acao === 'restaurar' && !idPattern.test(release)) throw new APIError('Release inválida.', 400)
  if (acao === 'revogar' && !hashPattern.test(alvo) && !mediaPattern.test(alvo)) throw new APIError('Alvo inválido.', 400)
  const revocation = acao === 'revogar_midia' ? revocationInput(input) : undefined
  const assinatura = hash(JSON.stringify(revocation ? [acao, ambiente, revocation] : [acao, ambiente, chosen, release, alvo]))
  const chave = hash(`${ambiente}:${user.id}:${key}`)
  const lookup = async () => {
    const { docs: [job] } = await req.payload.find({
      collection: 'publicacoes', where: { chave: { equals: chave } }, limit: 1, depth: 0,
      overrideAccess: false, req,
    })
    if (job && job.assinatura !== assinatura) throw new APIError('Chave já usada para outro pedido.', 409)
    return job
  }
  const answer = (job: { id: number | string; [key: string]: unknown }) =>
    Response.json({ id: job.id, release: job.release, estado: job.estado }, { status: 202 })
  const existing = await lookup()
  if (existing) return answer(existing)

  const transaction = await req.payload.db.beginTransaction({ isolationLevel: 'read committed' })
  if (transaction == null) throw new APIError('Transação indisponível.', 503)
  req.transactionID = transaction
  try {
    const db = req.payload.db as typeof req.payload.db & Pick<PostgresAdapter, 'sessions'>
    const session = db.sessions[String(transaction)]
    if (!session) throw new APIError('Sessão de publicação indisponível.', 503)
    await session.db.execute(sql`SELECT pg_advisory_xact_lock(502021)`)
    const jobRelease = randomUUID()
    let pedido: Intent
    if (revocation) {
      const blocked = await registerMediaRevocation(req, jobRelease, revocation)
      if (blocked !== jobRelease) {
        const { rows: [prior] } = await session.db.execute(sql`
          SELECT id,release,estado FROM publicacoes WHERE release=${blocked} AND ambiente=${ambiente}
        `)
        await req.payload.db.commitTransaction(transaction)
        return prior ? answer(prior as { id: number; release: string; estado: string })
          : Response.json({ revogacao: blocked, estado: 'bloqueada' }, { status: 202 })
      }
      pedido = { acao: 'revogar_midia' }
    } else if (acao === 'publicar') {
      const registros = []
      for (const item of chosen) registros.push(await capture(req, item))
      pedido = { acao, registros }
    } else {
      pedido = acao === 'restaurar' ? { acao, release } : { acao: 'revogar', alvo }
    }
    await req.payload.create({
      collection: 'publicacoes', req, overrideAccess: false, context: { publication: enqueue },
      data: {
        pedido, chave, assinatura, ambiente, operador: Number(user.id),
        escopo: user.perfil === 'regional' ? relationID(user.regional) : undefined,
        estado: 'pendente', release: jobRelease,
      },
    })
    await req.payload.db.commitTransaction(transaction)
  } catch (error) {
    await req.payload.db.rollbackTransaction(transaction)
    delete req.transactionID
    const winner = await lookup()
    if (winner) return answer(winner)
    throw error
  } finally {
    delete req.transactionID
  }
  const committed = await lookup()
  if (!committed) throw new APIError('Gravação da intenção não confirmada.', 503)
  return answer(committed)
}

async function revocationStatus(req: PayloadRequest) {
  if (actor(req)?.perfil !== 'geral') deny()
  await checkUnit(req)
  const id = relationID(req.routeParams?.id)
  if (!id) throw new APIError('Revogação indisponível.', 404)
  const ambiente = publicationEnvironment()
  const { rows: [job] } = await mediaPool(req.payload).query(
    `SELECT j.id AS execucao,j.release,j.estado,j.erro FROM publicacoes initial
     JOIN publicacoes j ON j.ambiente=initial.ambiente AND j.pedido->>'acao'='revogar_midia'
       AND coalesce(j.pedido->>'operacao',j.release)=coalesce(initial.pedido->>'operacao',initial.release)
     WHERE initial.id=$1 AND initial.ambiente=$2 AND initial.pedido->>'acao'='revogar_midia'
     ORDER BY j.id DESC LIMIT 1`, [id, ambiente],
  )
  if (!job) throw new APIError('Revogação indisponível.', 404)
  const result = { bloqueioRegistrado: true, segurancaPendente: job.estado !== 'publicado', execucao: job.execucao,
    estado: job.estado, erro: job.erro, efeitoPublico: 'pendente', referenciasRetiradas: 0,
    releasesRetidasRetiradas: 0, chavesBloqueadas: 0, origemInconclusiva: false, urlDiretaVerificada: false }
  if (job.estado === 'publicado') {
    const vault = new RecoveryStorage(ambiente)
    try {
      const pointer = await new ReleaseStore(ambiente).pointer()
      if (!pointer) throw new Error('Manifesto de revogação ausente.')
      const journal = await readRevocations(vault, pointer.value)
      await verifyEvidence(vault, pointer.value, journal)
      const entry = [...journal.values()].find(event => event.operacao === job.release)
      if (!entry || entry.versao === 1) throw new Error('Revogação de mídia sem recibo.')
      result.chavesBloqueadas = entry.alvos.length
      const effects = entry.versao === 3 ? entry.efeitos : undefined
      result.referenciasRetiradas = effects?.referencias ?? 0
      result.releasesRetidasRetiradas = effects?.retidas ?? 0
      result.origemInconclusiva = effects?.inconclusiva ?? false
      const pending = effects ? effects.pendentes.length > 0 : entry.alvos.length < entry.escopo.chaves.length
      const applied = result.referenciasRetiradas || result.releasesRetidasRetiradas || result.chavesBloqueadas
      result.efeitoPublico = result.origemInconclusiva ? (applied ? 'parcial_v1' : 'pendente_origem_v1')
        : pending ? (applied ? 'parcial_v1' : 'pendente_contrato_v1')
        : result.chavesBloqueadas ? 'bloqueio_gateway_v1'
        : applied ? 'retirada_contextual_v1' : 'pendente_contrato_v1'
    } finally {
      vault.close()
    }
  }
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
}

async function retry(req: PayloadRequest) {
  const id = relationID(req.routeParams?.id)
  const requester = relationID(actor(req)?.id)
  if (!requester || !id) deny()
  const doc = await req.payload.findByID({
    collection: 'publicacoes', id, req, depth: 0, overrideAccess: false, disableErrors: true,
  })
  if (!doc) deny()
  const client = await mediaPool(req.payload).connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const ambiente = publicationEnvironment()
    await assertOperational(client)
    if (await securitySuspended(client, ambiente)) throw new APIError('Mudança de segurança pendente de reconciliação.', 503)
    const { rows: [job] } = await client.query<PublicationRequest & { estado: string; tentativas: string }>(`
      SELECT id,release,ambiente,operador,pedido,estado,tentativas FROM publicacoes
      WHERE id=$1 AND ambiente=$2
    `, [id, ambiente])
    if (!job) throw new APIError('Pedido indisponível para repetição.', 409)
    if (job.pedido.acao === 'revogar_midia') {
      if (actor(req)?.perfil !== 'geral') deny()
      const { rows: [tx] } = await client.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid')
      const { rows: [resumed] } = await client.query<{ id: number | null }>(
        'SELECT public.poc_retomar_revogacao_midia($1,$2) AS id',
        securityProof(['retomar_midia', tx.xid, requester, id, ambiente, randomUUID()]),
      )
      if (!resumed?.id) throw new APIError('Revogação indisponível para retomada.', 409)
      const { rows: [next] } = await client.query('SELECT id,release,estado FROM publicacoes WHERE id=$1', [resumed.id])
      await client.query('COMMIT')
      return Response.json(next, { status: 202 })
    }
    const { rows: [locked] } = await client.query<PublicationRequest>(`
      SELECT id,release,ambiente,operador,pedido FROM publicacoes WHERE id=$1 AND ambiente=$2
        AND estado='falhou' AND tentativas<8 FOR UPDATE
    `, [id, ambiente])
    if (!locked) throw new APIError('Pedido indisponível para repetição.', 409)
    if (await publicationRefusal(client, locked, { lock: true, requester })) deny()
    await auditContext(client, req)
    await client.query("UPDATE publicacoes SET estado = 'pendente', erro = null, expira = null WHERE id = $1", [id])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  return Response.json({ estado: 'pendente' }, { status: 202 })
}
