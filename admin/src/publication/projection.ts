import { createHmac } from 'node:crypto'
import { APIError, type PayloadRequest } from 'payload'
import { actor, deny, relationID } from '../access/policies.ts'
import { unitMediaIssue, unitPublicationIssue } from '../access/organization.ts'
import { peopleRequireNewContract, personPublicationIssue } from '../access/people.ts'
import { sql } from '@payloadcms/db-postgres'
import { session } from '../security/database.ts'
import { eligiblePoster } from '../media/approval.ts'
import { activitiesRequireNewContract, activityPublicationIssue } from '../domain/activities.ts'
import { grantUse } from '../media/uses.ts'
import type { Rows, Section } from './contract.ts'

export type Selection = { colecao: Section; id: number }
export type PendingRow = {
  colecao: Section
  id: string
  sourceId: number
  dado: Rows[Section] | null
  capa?: number
  altCapa?: string
  video?: number
  unidade?: number
  autorizacaoCapa?: string
}
export type Intent =
  | { acao: 'publicar'; registros: PendingRow[] }
  | { acao: 'restaurar'; release: string }
  | { acao: 'revogar'; alvo: string }
  | { acao: 'revogar_midia'; operacao?: string }

export function stableID(section: Section, id: number) {
  const key = process.env.POC_PUBLIC_ID_SECRET ?? process.env.PAYLOAD_SECRET
  if (!key || key.length < 32) throw new Error('Configure a chave de identificadores públicos.')
  return createHmac('sha256', key).update(`${section}:${id}`).digest('hex')
}

function cleanURL(value: string) {
  if (!value) return ''
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}

export async function capture(req: PayloadRequest, selection: Selection): Promise<PendingRow> {
  const { colecao, id } = selection
  const user = actor(req)
  if (!user) deny()
  const doc = await req.payload.findByID({
    collection: colecao === 'sedes' ? 'regionais' : colecao, id, depth: 0,
    overrideAccess: false, req, disableErrors: true, ...(colecao === 'agenda' ? { draft: false } : {}),
  })
  if (!doc) deny('Registro fora do escopo de publicação.')
  const unidade = colecao === 'sedes' ? id : colecao === 'diretoria' ? undefined : relationID(doc.regional)
  if (user.perfil === 'regional' && (colecao === 'diretoria' || unidade !== relationID(user.regional))) deny()
  const publicId = stableID(colecao, id)
  if (doc.ativo !== true) return { colecao, id: publicId, sourceId: id, dado: null, unidade }

  if (colecao === 'agenda' || colecao === 'eventos') {
    if (colecao === 'agenda' && doc._status !== 'published') {
      throw new APIError('A Agenda deve ser aprovada no CMS antes da geração pública.', 409)
    }
    const issue = await activityPublicationIssue(req, colecao, doc)
    throw new APIError(issue ?? activitiesRequireNewContract, 409)
  }
  if (colecao === 'membros' || colecao === 'diretoria') {
    const issue = await personPublicationIssue(req, colecao, doc)
    throw new APIError(issue ?? peopleRequireNewContract, 409)
  }
  const capa = relationID(doc.capaMidia)
  const issue = unitPublicationIssue(doc, capa)
  if (issue) throw new APIError(issue, 409)
  const trx = await session(req)
  if (!trx) throw new APIError('Validação exige transação.', 409)
  const { rows } = await trx.execute(sql`
    SELECT m.id FROM regionais_representantes r JOIN membros m ON m.id = r.membro_id
    WHERE r._parent_id = ${id} AND NOT m.ativo
  `)
  if (rows.length) throw new APIError('Regularize os representantes inativos antes de publicar.', 409)
  const altCapa = typeof doc.altNoUso === 'string' ? doc.altNoUso.trim() || undefined : undefined
  const text = (field: string) => typeof doc[field] === 'string' ? doc[field] as string : ''
  const dado = {
    id: publicId, regional: null, nome: text('nome'), slug: text('slug'), tipo: text('tipo'),
    cidade: text('cidade'), estado: text('estado'), sobre: text('sobre'),
    whatsapp: /^\+?[0-9() -]{7,24}$/.test(text('whatsapp')) ? text('whatsapp') : '',
    instagram: text('instagram'), endereco: text('endereco'),
    localizacao: cleanURL(text('localizacao')), ordem: Number(doc.ordem ?? 0),
  }
  let autorizacaoCapa: string | undefined
  if (capa) {
    const issue = await unitMediaIssue(req, id, capa)
    if (issue) throw new APIError(issue, 409)
    const media = await req.payload.findByID({
      collection: 'midias', id: capa, depth: 0, overrideAccess: false, req, disableErrors: true,
    })
    const { rows: [confirmed] } = await trx.execute(sql`SELECT id FROM midias_vigentes WHERE midia_id=${capa}`)
    if (!confirmed || !eligiblePoster(media, unidade, true)) throw new APIError('A capa deve estar aprovada e pertencer ao mesmo âmbito.', 409)
    const { rows: [use] } = await trx.execute(sql`
      SELECT id FROM midias_uso_atual WHERE entidade='regionais' AND registro=${id} AND contexto='capa' AND midia_id=${capa}
    `)
    if (!use) throw new APIError('A capa exige uma utilização compatível.', 409)
    autorizacaoCapa = await grantUse(req, String(use.id), 'site_institucional', undefined, true)
  }
  return { colecao, id: publicId, sourceId: id, dado, capa, altCapa, unidade, autorizacaoCapa }
}
