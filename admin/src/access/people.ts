import { mediaUseIssue } from '../media/uses.ts'
import { sql } from '@payloadcms/db-postgres'
import { APIError, type CollectionAfterChangeHook, type CollectionBeforeChangeHook, type CollectionConfig, type Field, type PayloadRequest } from 'payload'
import { approvedPhoto, eligiblePoster } from '../media/approval.ts'
import { publicationEnvironment } from '../publication/store.ts'
import { session } from '../security/database.ts'
import { actor, canUsePanel, deny, geral, rejectNested, relationID } from './policies.ts'

const text = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim())
const position = (value: unknown) => typeof value === 'number' && Number.isInteger(value) &&
  value >= -2147483648 && value <= 2147483647

function invalid(message: string): never {
  throw new APIError(message, 400)
}

export const altField: Field = { name: 'altNoUso', type: 'text', maxLength: 250 }
export const orderField: Field = { name: 'ordem', type: 'number' }
export const rankField: Field = { name: 'patente', type: 'relationship', relationTo: 'patentes', maxDepth: 0 }

export const patentes: CollectionConfig = {
  slug: 'patentes',
  labels: { singular: 'Patente', plural: 'Patentes' },
  admin: { useAsTitle: 'nome' },
  defaultSort: ['ordem', 'id'],
  lockDocuments: false,
  timestamps: false,
  access: { read: canUsePanel, create: geral, update: geral, delete: () => false },
  hooks: {
    beforeChange: [({ data, operation, originalDoc }) => {
      if (operation === 'create' && (!text(data.codigo) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.codigo))) {
        invalid('Informe um código de patente válido.')
      }
      if (operation === 'update' && Object.hasOwn(data, 'codigo') && data.codigo !== originalDoc?.codigo) {
        invalid('O código da patente é permanente.')
      }
      if (!text(data.nome ?? originalDoc?.nome) || !position(data.ordem ?? originalDoc?.ordem)) {
        invalid('Informe nome e ordem inteira para a patente.')
      }
      return data
    }],
  },
  fields: [
    { name: 'codigo', type: 'text', unique: true, required: true, maxLength: 80 },
    { name: 'nome', type: 'text', required: true, maxLength: 150 },
    { ...orderField, required: true },
    { name: 'ativo', type: 'checkbox', required: true, defaultValue: true },
  ],
}

const valueAfter = (key: string, data: Record<string, unknown>, original?: Record<string, unknown>) =>
  Object.hasOwn(data, key) ? data[key] : original?.[key]

async function photo(req: PayloadRequest, id: number) {
  return req.payload.findByID({
    collection: 'midias', id, depth: 0, req, overrideAccess: false, disableErrors: true,
  })
}

export const validatePerson: CollectionBeforeChangeHook = async ({ data, originalDoc, req, operation, collection }) => {
  const user = actor(req)
  if (!user) deny()
  const member = collection.slug === 'membros'
  const source = data.reaproveitarMembro
  delete data.reaproveitadoDe
  delete data.patenteLegada
  delete data.reaproveitarMembro

  if (!member) {
    if (user.perfil !== 'geral') deny()
    rejectNested(data.membro)
    rejectNested(data.regional)
    rejectNested(source)
    if (source != null) {
      const trx = await session(req)
      if (!trx) throw new APIError('Reaproveitamento exige transação.', 409)
      const { rows: [origin] } = await trx.execute(sql`
        SELECT id, titulo, cargo, patente_id, regional_id FROM membros WHERE id = ${relationID(source)} AND ativo FOR SHARE
      `)
      if (!origin) invalid('Selecione um membro ativo para reaproveitamento.')
      data.nomePublico = origin.titulo
      data.cargo = origin.cargo ?? valueAfter('cargo', data, originalDoc)
      data.patente = origin.patente_id ?? null
      data.regional = origin.regional_id
      data.membro = data.reaproveitadoDe = origin.id
    }
  }

  const rank = valueAfter('patente', data, originalDoc)
  rejectNested(rank)
  const unit = relationID(valueAfter('regional', data, originalDoc))
  const changedUnit = member && unit !== relationID(originalDoc?.regional)
  const name = member ? 'titulo' : 'nomePublico'
  if (!text(valueAfter(name, data, originalDoc))) invalid('Informe o nome de exibição.')
  if (operation === 'create' && (!position(data.ordem) || (member ? !relationID(rank) : !text(data.cargo)))) {
    invalid(member ? 'Informe patente e ordem inteira para o membro.' : 'Informe cargo e ordem inteira para a Diretoria.')
  }
  if (Object.hasOwn(data, 'ordem') && !position(data.ordem) && data.ordem !== originalDoc?.ordem) invalid('Informe uma ordem inteira.')
  if (member && relationID(originalDoc?.patente) && !relationID(rank)) invalid('Informe uma patente para o membro.')
  if (!member && text(originalDoc?.cargo) && !text(valueAfter('cargo', data, originalDoc))) invalid('Informe o cargo da Diretoria.')
  if (member && operation === 'update' && changedUnit && user.perfil !== 'geral') deny()
  if (member && !unit) invalid('Informe uma unidade para o membro.')

  const field = member ? 'fotoMidia' : 'capaMidia'
  const reference = valueAfter(field, data, originalDoc)
  rejectNested(reference)
  const id = relationID(reference)
  if (id && (changedUnit || id !== relationID(originalDoc?.[field])) &&
      !eligiblePoster(await photo(req, id), member ? unit : undefined, false)) {
    deny(member ? 'A foto deve ser da unidade do membro. Substitua ou desvincule a foto antes da transferência.'
      : 'Selecione uma fotografia nacional pronta. O reaproveitamento regional de fotografias está indisponível.')
  }
  return data
}

export async function personPublicationIssue(req: PayloadRequest, section: 'membros' | 'diretoria', doc: Record<string, unknown>) {
  const member = section === 'membros'
  const unit = relationID(doc.regional)
  if (!text(doc[member ? 'titulo' : 'nomePublico']) || !position(doc.ordem) ||
      (member ? !unit || !relationID(doc.patente) : !text(doc.cargo))) {
    return 'Regularize os campos obrigatórios do cadastro antes de publicar.'
  }
  const cover = relationID(doc[member ? 'fotoMidia' : 'capaMidia'])
  if (cover) {
    const issue = await mediaUseIssue(req, { entidade: section, registro: doc.id, contexto: 'foto', midia: cover })
    if (issue) return issue
  }
  const image = cover ? await photo(req, cover) : null
  const trx = await session(req)
  const confirmed = cover && trx && (await trx.execute(sql`SELECT id FROM midias_vigentes WHERE midia_id=${cover}`)).rows[0]
  if (!confirmed || !approvedPhoto(image, member ? unit : undefined)) {
    return 'Informe uma fotografia aprovada e com texto alternativo válido no mesmo âmbito.'
  }
  if (!approvedPhoto(image, member ? unit : undefined, doc.altNoUso)) {
    return 'Informe um texto alternativo contextual descritivo.'
  }
}

export const peopleRequireNewContract = 'A publicação deste cadastro exige evolução coordenada do contrato público v1.'

type Representative = { membro?: unknown; referenciaHistorica?: unknown }
function representation(items: unknown) {
  return Array.isArray(items) ? items.map((item: Representative) => ({
    membro: relationID(item?.membro) ?? null,
    referenciaHistorica: item?.referenciaHistorica ?? null,
  })) : []
}

export const validateRepresentatives: CollectionBeforeChangeHook = async ({ data, originalDoc, req }) => {
  if (!Array.isArray(data.representantes)) return data
  const previous = representation(originalDoc?.representantes)
  const next = representation(data.representantes)
  if (JSON.stringify(next) === JSON.stringify(previous)) return data
  if (!geral({ req })) deny()
  const unit = relationID(originalDoc?.id)
  const trx = await session(req)
  if (!trx) throw new APIError('Representação exige transação.', 409)
  for (const [i, entry] of next.entries()) {
    rejectNested(data.representantes[i]?.membro)
    const { membro, referenciaHistorica } = entry
    if (!membro) {
      if (!text(referenciaHistorica) || referenciaHistorica.length > 250) invalid('Informe um membro ou uma referência histórica.')
      continue
    }
    if (referenciaHistorica != null && referenciaHistorica !== '') invalid('Selecione somente uma origem por representante.')
    data.representantes[i].referenciaHistorica = null
    const { rows: [target] } = await trx.execute(sql`SELECT ativo, regional_id FROM membros WHERE id = ${membro} FOR SHARE`)
    if (!unit || target?.regional_id !== unit || (!target.ativo && !previous.some(item => item.membro === membro))) {
      invalid('Vincule apenas um membro ativo da mesma unidade.')
    }
  }
  return data
}

export const auditRepresentatives: CollectionAfterChangeHook = async ({ req, doc, previousDoc }) => {
  const before = JSON.stringify(representation(previousDoc?.representantes))
  const after = JSON.stringify(representation(doc.representantes))
  if (before === after) return
  const trx = await session(req)
  if (!trx) throw new APIError('Representação exige transação.', 409)
  await trx.execute(sql`
    INSERT INTO poc_audit (operador, ambiente, regional, operacao, entidade, registro, anterior, novo, resultado, correlacao)
    VALUES (${relationID(actor(req)?.id) ?? null}, ${publicationEnvironment()}, ${doc.id}, 'atribuir_representantes',
      'regionais', ${String(doc.id)}, ${before}::jsonb, ${after}::jsonb, 'sucesso',
      nullif(current_setting('poc.correlacao', true), '')::uuid)
  `)
}
