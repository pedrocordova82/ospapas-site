import { createHash } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { APIError, type CollectionAfterChangeHook, type CollectionBeforeChangeHook, type CollectionBeforeOperationHook, type Endpoint, type Field, type PayloadRequest } from 'payload'
import { actor, deny, geral, rejectNested, relationID } from '../access/policies.ts'
import { approvedPhoto, eligiblePoster, isApprovedVideo } from '../media/approval.ts'
import { grantUse, mediaUseIssue } from '../media/uses.ts'
import { session } from '../security/database.ts'
import { checkUnit } from '../security/controls.ts'
import { periodo, temporalField } from './temporal.ts'

type RecordData = Record<string, unknown>
type Domain = 'agenda' | 'eventos' | 'filantropia'
export const activitiesRequireNewContract = 'A publicação exige evolução coordenada do contrato público.'
const situations = ['a_confirmar', 'confirmado', 'adiado', 'cancelado', 'realizado']

const text = (name: string): Extract<Field, { type: 'text' }> => ({ name, type: 'text' })
const link = (name: string, relationTo: string): Extract<Field, { type: 'relationship' }> => ({ name, type: 'relationship', relationTo, maxDepth: 0 })
const category = link('categoria', 'categoriasAtividades')
const flag = (name: string): Field => ({ name, type: 'checkbox' })
const choose = (name: string, options: string[]): Field => ({ name, type: 'select', options })
const protectedField = { create: () => false, update: () => false, read: geral }
const privateField = { create: geral, update: geral, read: geral }
const confirmationFields: Field[] = [
  { name: 'verificar', type: 'checkbox', virtual: true, access: privateField },
  { ...text('evidencia'), access: privateField },
  { ...text('assinatura'), access: protectedField },
  { ...link('verificador', 'users'), access: protectedField },
  { name: 'verificadoEm', type: 'date', access: protectedField },
]

export const galleryLimit = 100
const galleryRevision = (domain: string, id: number, revision: unknown) => `${domain}:${id}:${revision}`
const galleryRevisionField: Field = {
  name: 'revisaoGaleria', type: 'text', admin: { readOnly: true },
  access: { create: () => false, update: () => false },
  hooks: { afterRead: [({ value, siblingData, collection }) => {
    const id = relationID(siblingData.id)
    return id && collection && typeof value === 'string' ? galleryRevision(collection.slug, id, value) : undefined
  }] },
}
const gallery = (privateUse = false): Field => ({
  name: 'galeria', type: 'array', maxRows: galleryLimit,
  fields: [
    { ...link('midia', 'midias'), required: true }, text('altNoUso'), link('poster', 'midias'),
    ...(privateUse ? [{ name: 'divulgacao', type: 'group', fields: [
      choose('situacao', ['pendente', 'autorizada', 'revogada']),
      { type: 'select', name: 'finalidade', options: ['site_institucional'] },
      ...confirmationFields,
    ] } as Field] : []),
  ],
})

export const agendaFields: Field[] = [
  category, text('organizador'), choose('situacao', situations), temporalField, text('horario'), text('local'),
  { name: 'descricao', type: 'textarea' }, text('linkExterno'), text('linkMapa'), text('altNoUso'), flag('destaque'),
]
export const eventFields: Field[] = [
  category, temporalField, { name: 'descricao', type: 'textarea' }, text('local'),
  text('altNoUso'), text('cidade'), text('estado'), flag('destaque'), galleryRevisionField, gallery(),
  { name: 'reaproveitarCompromisso', type: 'number', virtual: true, admin: { hidden: true } },
]
export const charityFields: Field[] = [
  text('cidade'), text('estado'), { name: 'descricao', type: 'textarea' }, temporalField, text('instituicao'),
  choose('apresentacao', ['recente', 'historica']), flag('responsabilidadeRegional'),
  { name: 'tiposAcao', type: 'array', maxRows: 50, fields: [{ ...link('tipo', 'tiposFilantropia'), required: true }] },
  { name: 'impacto', type: 'textarea' }, { name: 'quantidadeBeneficiarios', type: 'number', min: 0 },
  { name: 'publicoAtendidoInstituicao', type: 'number', min: 0 },
  { name: 'confirmacao', type: 'group', fields: confirmationFields },
  galleryRevisionField, gallery(true), flag('destaque'),
]

const present = (v: unknown) => typeof v === 'string' && v.trim().length > 0
const hash = (values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const group = (value: unknown): RecordData => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordData : {}
const entries = (value: unknown): RecordData[] => Array.isArray(value) ? value.map(group) : []
const indicators = (doc: RecordData) => [
  present(doc.impacto) ? doc.impacto : null, doc.quantidadeBeneficiarios ?? null, doc.publicoAtendidoInstituicao ?? null,
]
const confirmedRows = new WeakMap<PayloadRequest, Set<number>>()
const clearedVerification = { evidencia: null, assinatura: null, verificador: null, verificadoEm: null }
const invalid = (message: string): never => { throw new APIError(message, 400) }

async function lockMedia(req: PayloadRequest, id: number) {
  const trx = await session(req)
  if (!trx) throw new APIError('Validação exige transação.', 409)
  const { rows: [asset] } = await trx.execute(sql`
    SELECT m.id, m.regional_id AS regional, m.tipo, m.fase, m.publicado, m.digest, m.otimizado, m.alt, m.poster, m.posterior,
      m.geracao_divulgacao, v.id AS versao, v.poster_versao_id,
      public.poc_uso_midia_impedido(NULL,m.uuid::uuid,v.id,NULL,NULL,NULL,NULL,NULL,NULL) AS impedida
    FROM midias m LEFT JOIN midias_vigentes v ON v.midia_id=m.id WHERE m.id = ${id} FOR SHARE OF m
  `)
  return asset
}

async function inspectMedia(req: PayloadRequest, row: RecordData, regional: number | undefined, publish: boolean, imageOnly = false, newPoster = false) {
  const id = relationID(row.midia)
  const chosen = relationID(row.poster)
  if (!id) deny('Informe uma mídia existente no mesmo âmbito.')
  const asset = await lockMedia(req, id)
  const image = asset?.tipo === 'imagem'
  if (!asset || relationID(asset.regional) !== regional || asset.fase !== 'pronta' ||
      (imageOnly && !image) || (!image && asset.tipo !== 'video') || (image && chosen)) {
    deny('Informe uma mídia pronta e autorizada para o contexto.')
  }
  const posterID = chosen ?? (image ? undefined : relationID(asset.posterior))
  const poster = posterID ? await lockMedia(req, posterID) : undefined
  if (posterID && (!eligiblePoster(poster, regional, publish) || ((publish || newPoster) && poster?.impedida))) deny('O pôster deve estar pronto e autorizado no mesmo âmbito.')
  if (publish && (image ? !approvedPhoto(asset, regional, row.altNoUso)
    : !isApprovedVideo(asset, regional) || (!present(asset.poster) && !poster))) {
    deny('A divulgação exige mídia aprovada, alt descritivo e pôster válido quando aplicável.')
  }
  const confirmed = asset.versao && (!posterID || (poster?.versao && (chosen || poster.versao === asset.poster_versao_id)))
  if (!confirmed && publish) invalid('Confirme a versão da mídia e do pôster antes da divulgação.')
  if (!confirmed) return
  return hash([asset.versao, asset.geracao_divulgacao, poster?.versao, poster?.geracao_divulgacao])
}

export async function activityPublicationIssue(req: PayloadRequest, domain: Domain, doc: RecordData) {
  const regional = relationID(doc.regional)
  if (!present(doc.titulo) || !doc.periodo ||
      (domain !== 'filantropia' && !relationID(doc.categoria))) return 'Preencha título, período e categoria quando aplicável.'
  periodo(doc.periodo, domain === 'agenda')
  if (domain === 'agenda' && (!present(doc.organizador) || !situations.includes(String(doc.situacao)))) {
    return 'Agenda exige organizador e situação.'
  }
  if (domain === 'eventos' && (!present(doc.descricao) || !relationID(doc.capaMidia))) {
    return 'Evento exige descrição e capa.'
  }
  if (domain === 'filantropia') {
    if (!present(doc.cidade) || !present(doc.estado) || !present(doc.descricao) ||
        !['recente', 'historica'].includes(String(doc.apresentacao)) ||
        (doc.responsabilidadeRegional === true && !regional)) return 'Preencha cidade, estado, descrição, apresentação e unidade responsável quando aplicável.'
    const values = indicators(doc)
    const confirmation = group(doc.confirmacao)
    if (values.some(v => v != null) && (!present(confirmation.evidencia) ||
      confirmation.assinatura !== hash(values) || !relationID(confirmation.verificador) || !confirmation.verificadoEm)) {
      return 'Confirme os valores dos indicadores antes da divulgação.'
    }
  }
  for (const [contexto, media] of [['capa', doc.capaMidia], ['video', doc.videoMidia]] as const) {
    const midia = relationID(media)
    if (!midia) continue
    const issue = await mediaUseIssue(req, { entidade: domain, registro: doc.id, contexto, midia })
    if (issue) return issue
    await inspectMedia(req, { midia, altNoUso: doc.altNoUso }, regional, true, contexto === 'capa')
  }
  for (const row of entries(doc.galeria)) {
    const midia = relationID(row.midia)
    if (midia) {
      const issue = await mediaUseIssue(req, { entidade: domain, registro: doc.id, contexto: 'galeria', midia,
        item: row.id, poster: relationID(row.poster) }, domain === 'filantropia')
      if (issue) return issue
    }
    const version = await inspectMedia(req, row, regional, true)
    const grant = group(row.divulgacao)
    if (domain === 'filantropia' && (grant.situacao !== 'autorizada' || grant.finalidade !== 'site_institucional' ||
        !present(grant.evidencia) || !relationID(grant.verificador) || !grant.verificadoEm ||
        grant.assinatura !== hash([doc.id, regional, grant.finalidade, version]))) {
      return 'A autorização de divulgação deve corresponder à mídia, versão, ação e finalidade.'
    }
  }
}

function verified(req: PayloadRequest, evidence: unknown, signature: string): RecordData {
  if (typeof evidence !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(evidence)) {
    invalid('Informe a referência interna opaca da evidência.')
  }
  return { evidencia: evidence, assinatura: signature, verificador: relationID(actor(req)?.id), verificadoEm: new Date().toISOString() }
}

const submittedGalleryIds = new WeakMap<PayloadRequest, string[]>()

export const validateGalleryInput: CollectionBeforeOperationHook = ({ operation, args, req }) => {
  if (operation !== 'create' && operation !== 'update') return
  submittedGalleryIds.delete(req)
  if (!Object.hasOwn(args.data ?? {}, 'galeria')) return
  const gallery = args.data?.galeria
  if (gallery != null && !Array.isArray(gallery)) invalid('Informe uma lista de itens da galeria.')
  const rows = entries(gallery)
  const ids = rows.flatMap(row => row.id == null ? [] : [row.id])
  if (rows.length > galleryLimit || ids.some(id => typeof id !== 'string' || !id || id.length > 128) ||
      new Set(ids).size !== ids.length) invalid('Informe até 100 itens com identidades distintas.')
  submittedGalleryIds.set(req, ids as string[])
}

async function galleryIdentity(req: PayloadRequest, domain: Domain, original: RecordData | undefined,
  previous: Map<unknown, RecordData>, revisionRequired: boolean) {
  const ids = submittedGalleryIds.get(req)
  const parent = relationID(original?.id)
  const trx = await session(req)
  if (parent) {
    const expected = revisionRequired ? req.headers.get('if-match') : null
    if (revisionRequired && expected === null) throw new APIError('Envie a revisão consultada da galeria em If-Match.', 428)
    if (!trx) throw new APIError('A edição de galeria exige transação.', 409)
    const table = domain === 'eventos' ? sql`eventos` : sql`filantropia`
    const { rows: [current] } = await trx.execute(sql`
      SELECT revisao_galeria FROM ${table} WHERE id=${parent} FOR UPDATE
    `)
    const revision = current && galleryRevision(domain, parent, current.revisao_galeria)
    if (!revision || revision !== original?.revisaoGaleria || (expected !== null && expected !== JSON.stringify(revision))) {
      throw new APIError('O registro mudou. Consulte a versão atual antes de editar.', 409)
    }
  }
  const reused = ids?.filter(id => !previous.has(id))
  if (!reused?.length) return
  if (!trx || !parent) invalid('Uma nova atribuição recebe sua identidade no servidor.')
  const { rows: matches } = await trx!.execute(sql`
    SELECT item FROM midias_utilizacoes WHERE entidade=${domain} AND registro=${parent}
      AND contexto='galeria' AND item IN (${sql.join(reused.map(id => sql`${id}`), sql`,`)})
  `)
  if (matches.length !== reused.length) invalid('Identidade de item indisponível neste contexto.')
}

export const validateActivity: CollectionBeforeChangeHook = async ({ data, originalDoc, collection, operation, req }) => {
  const domain = collection.slug as Domain
  if (!actor(req) || (domain === 'filantropia' && !geral({ req }))) deny()
  if (domain === 'eventos' && data.reaproveitarCompromisso != null) {
    if (originalDoc?.id) invalid('Reaproveite dados ao criar um evento.')
    const raw = data.reaproveitarCompromisso
    rejectNested(raw)
    const source = await req.payload.findByID({
      collection: 'agenda', id: relationID(raw)!, draft: true, depth: 0, req, overrideAccess: false, disableErrors: true,
    })
    if (!source || relationID(source.regional) !== relationID(data.regional)) deny('Compromisso fora do âmbito do evento.')
    for (const field of ['titulo', 'categoria', 'periodo', 'descricao', 'local', 'capaMidia', 'altNoUso']) {
      if (field === 'periodo' && group(source.periodo).indefinido === true) continue
      if (data[field] == null && source[field] != null) data[field] = source[field]
    }
    data.compromisso = source.id
  }
  rejectNested(data.categoria)
  if ('periodo' in data) data.periodo = periodo(data.periodo, domain === 'agenda') ?? null
  for (const name of ['linkExterno', 'linkMapa']) {
    if (data[name] == null || data[name] === '') continue
    const link = typeof data[name] === 'string' ? URL.parse(data[name]) : null
    if (!link || !['https:', 'http:'].includes(link.protocol) || link.username || link.password) invalid('Informe um link HTTP ou HTTPS válido.')
  }
  if (data.horario != null && data.horario !== '' && (typeof data.horario !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(data.horario))) {
    invalid('Informe o horário civil no formato HH:MM.')
  }
  const doc = { ...originalDoc, ...data }
  const categoryID = relationID(doc.categoria)
  if (domain !== 'filantropia' && categoryID && categoryID !== relationID(originalDoc?.categoria)) {
    const trx = await session(req)
    if (!trx) throw new APIError('Validação exige transação.', 409)
    const applicable = domain === 'agenda' ? sql`agenda` : sql`eventos`
    const { rows: [entry] } = await trx.execute(sql`
      SELECT ativo AND ${applicable} AS permitido FROM categorias_atividades WHERE id = ${categoryID} FOR SHARE
    `)
    if (entry?.permitido !== true) invalid('Informe uma categoria ativa e aplicável ao módulo.')
  }
  const regional = relationID(doc.regional)
  const gallerySubmitted = submittedGalleryIds.has(req) || (operation === 'create' && Array.isArray(data.galeria))
  const contextChanged = domain === 'filantropia' && Boolean(originalDoc?.id) &&
    (regional !== relationID(originalDoc?.regional) ||
      (doc.responsabilidadeRegional === true) !== (originalDoc?.responsabilidadeRegional === true))
  const eligibilityChanged = domain !== 'agenda' && Boolean(originalDoc?.id) &&
    (doc.ativo !== false) !== (originalDoc?.ativo !== false)
  const previousGallery = operation === 'update' ? entries(originalDoc?.galeria) : []
  const previousRows = new Map(previousGallery.map(row => [row.id, row]))
  if (domain !== 'agenda' && (operation === 'update' || gallerySubmitted)) {
    // O Payload pode gravar a galeria da leitura inicial mesmo se o cliente omitir o campo.
    const revisionRequired = gallerySubmitted || ((contextChanged || eligibilityChanged) && previousRows.size > 0)
    await galleryIdentity(req, domain, operation === 'update' ? originalDoc : undefined, previousRows, revisionRequired)
  }
  if (gallerySubmitted || previousGallery.length > 0) {
    const verifiedItems = new Set<number>()
    confirmedRows.set(req, verifiedItems)
    data.galeria = await Promise.all((gallerySubmitted ? entries(doc.galeria) : previousGallery).map(async (row, index) => {
      if (gallerySubmitted) {
        rejectNested(row.midia)
        rejectNested(row.poster)
      }
      const previousRow = previousRows.get(row.id)
      const changedPoster = relationID(row.poster) !== relationID(previousRow?.poster) ||
        relationID(row.midia) !== relationID(previousRow?.midia)
      const version = await inspectMedia(req, row, regional, false, false, changedPoster)
      if (domain !== 'filantropia') return row
      const grant = gallerySubmitted ? group(row.divulgacao) : {}
      const previous = group(previousRow?.divulgacao)
      if (grant.situacao === 'autorizada' && grant.verificar === true) {
        if (!version) invalid('Confirme a versão da mídia e do pôster antes de autorizar a divulgação.')
        if (!originalDoc?.id || grant.finalidade !== 'site_institucional') invalid('Salve a ação e informe a finalidade antes de autorizar a divulgação.')
        verifiedItems.add(index)
        return { ...row, divulgacao: { ...verified(req, grant.evidencia, hash([originalDoc.id, regional, grant.finalidade, version])),
          finalidade: grant.finalidade, situacao: 'autorizada' } }
      }
      if (grant.situacao === 'revogada' || previous.situacao === 'revogada') {
        return { ...row, divulgacao: { ...clearedVerification, finalidade: previous.finalidade ?? null, situacao: 'revogada' } }
      }
      if (previous.situacao === 'autorizada' && grant.situacao !== 'pendente' && !contextChanged &&
          (grant.finalidade === undefined || grant.finalidade === previous.finalidade) &&
          relationID(row.midia) === relationID(previousRow?.midia) &&
          relationID(row.poster) === relationID(previousRow?.poster) &&
          version && previous.assinatura === hash([originalDoc?.id, regional, previous.finalidade, version])) {
        return { ...row, divulgacao: previous }
      }
      return { ...row, divulgacao: { ...clearedVerification, finalidade: null, situacao: 'pendente' } }
    }))
    doc.galeria = data.galeria
  }
  if (domain !== 'agenda') delete data.revisaoGaleria
  if (domain === 'filantropia') {
    const trx = await session(req)
    if (!trx) throw new APIError('Validação exige transação.', 409)
    const types = entries(doc.tiposAcao).map(row => {
      if ('tiposAcao' in data) rejectNested(row.tipo)
      return relationID(row.tipo)
    })
    if (types.some(id => id === undefined) || new Set(types).size !== types.length) invalid('Selecione tipos distintos de filantropia.')
    const previous = new Set(entries(originalDoc?.tiposAcao).map(row => relationID(row.tipo)))
    for (const id of types.filter(id => !previous.has(id)).sort((a, b) => Number(a) - Number(b))) {
      const { rows: [type] } = await trx.execute(sql`SELECT ativo FROM tipos_filantropia WHERE id = ${id} FOR SHARE`)
      if (type?.ativo !== true) invalid('Selecione somente tipos ativos para novas atribuições.')
    }
    for (const quantity of [doc.quantidadeBeneficiarios, doc.publicoAtendidoInstituicao]) {
      if (quantity != null && (!Number.isSafeInteger(quantity) || Number(quantity) < 0)) invalid('Informe uma quantidade inteira não negativa.')
    }
    const input = group(data.confirmacao)
    const signature = hash(indicators(doc))
    if (input.verificar === true) data.confirmacao = verified(req, input.evidencia, signature)
    else if (signature !== hash(indicators(originalDoc ?? {}))) data.confirmacao = clearedVerification
    else if ('confirmacao' in data) data.confirmacao = group(originalDoc?.confirmacao)
  }
  if (domain === 'agenda' && data._status === 'published' && doc.ativo !== false) {
    const issue = await activityPublicationIssue(req, domain, doc)
    if (issue) invalid(issue)
  }
  return data
}

export const confirmCharityUses: CollectionAfterChangeHook = async ({ doc, req }) => {
  const items = confirmedRows.get(req)
  confirmedRows.delete(req)
  if (!items?.size) return doc
  const trx = await session(req)
  if (!trx) throw new APIError('A autorização exige transação.', 409)
  await trx.execute(sql`SELECT public.poc_sincronizar_uso_midia('filantropia',${doc.id})`)
  for (const index of items) {
    const item = entries(doc.galeria)[index]
    const grant = group(item?.divulgacao)
    const { rows: [use] } = await trx.execute(sql`
      SELECT id FROM midias_uso_atual WHERE entidade='filantropia' AND registro=${doc.id} AND item=${item?.id}
    `)
    if (!use || typeof grant.evidencia !== 'string') throw new APIError('A utilização exige verificação explícita.', 409)
    await grantUse(req, String(use.id), 'site_institucional', grant.evidencia)
  }
  return doc
}

export function validatePublicationEndpoint(domain: Domain): Endpoint {
  return {
    method: 'post', path: '/:id/validar-publicacao',
    handler: async req => {
      await checkUnit(req)
      const id = relationID(req.routeParams?.id)
      if (!id) deny()
      const transaction = await req.payload.db.beginTransaction()
      if (transaction == null) throw new APIError('Validação exige transação.', 409)
      req.transactionID = transaction
      try {
        const doc = await req.payload.findByID({
          collection: domain, id, depth: 0, overrideAccess: false, req, disableErrors: true,
          ...(domain === 'agenda' ? { draft: true } : {}),
        })
        if (!doc) deny()
        const issue = await activityPublicationIssue(req, domain, doc)
        if (issue) invalid(issue)
        return Response.json({ valido: true, publicacaoDisponivel: false }, { headers: { 'Cache-Control': 'no-store' } })
      } finally {
        delete req.transactionID
        await req.payload.db.rollbackTransaction(transaction)
      }
    },
  }
}
