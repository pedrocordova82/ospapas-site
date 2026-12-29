import { fixtureDatabase } from './fixture-db.ts'
import { assertDisposableDatabase } from '../src/experimental.ts'
import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createLocalReq, getPayload, type Payload } from 'payload'
import { postgres, query } from '../src/security/recovery-db.ts'
import sharp from 'sharp'
import { closeStorage } from '../src/media/storage.ts'
import { workOnce } from '../src/media/worker.ts'
import { mediaPool } from '../src/media/model.ts'

type Doc = { id: number; [key: string]: unknown }
type Page = { docs: Doc[]; totalDocs: number; totalPages: number }
type Session = { token: string; user: Doc }
type Content = 'regionais' | 'membros' | 'agenda' | 'eventos' | 'diretoria' | 'users'

const { POC_ADMIN_EMAIL, POC_ADMIN_PASSWORD } = process.env
assert.ok(POC_ADMIN_EMAIL && POC_ADMIN_PASSWORD)
const password = randomBytes(24).toString('hex')
const suffix = randomBytes(4).toString('hex')
const regionEmail = (name: string) => `${name}-${suffix}@example.invalid`
let payload: Payload
let bundle: string
let child: ChildProcess | undefined
let base: string
let geral: Session
let brasilia: Session
let brasilia2: Session
let rio: Session
let df: Doc
let rj: Doc
let membroDF: Doc
let membroRJ: Doc
let agendaDF: Doc
let agendaRJ: Doc
let eventoDF: Doc
let eventoRJ: Doc
let nacional: Doc
let diretor: Doc

async function api(path: string, session?: Session, method = 'GET', body?: object, revision?: unknown) {
  const headers = new Headers()
  if (session) headers.set('Authorization', `JWT ${session.token}`)
  if (body) headers.set('Content-Type', 'application/json')
  if (revision !== undefined) headers.set('If-Match', JSON.stringify(revision))
  return fetch(base + '/api/' + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
  })
}

async function json<T>(response: Response, expected = 200): Promise<T> {
  if (response.status !== expected) {
    assert.equal(response.status, expected, `${response.url.replace(base, '')}: ${await response.text()}`)
  }
  return response.json() as Promise<T>
}

async function denied(response: Response, statuses = [401, 403, 404]) {
  assert.ok(statuses.includes(response.status), `HTTP inesperado ${response.status} em ${response.url.replace(base, '')}`)
  await response.body?.cancel()
}

async function write(path: string, session: Session, data: object, create = false, revision?: unknown) {
  const response = await api(path, session, create ? 'POST' : 'PATCH', data, revision)
  return (await json<{ doc: Doc }>(response, create ? 201 : 200)).doc
}

async function login(email: string, pass = password) {
  return json<Session>(await api('users/login', undefined, 'POST', { email, password: pass }))
}

async function local(session: Session) {
  const headers = new Headers({ Authorization: `JWT ${session.token}` })
  const { user } = await payload.auth({ headers })
  assert.ok(user)
  return createLocalReq({ user, req: { headers } }, payload)
}

async function persisted(collection: Content, id: number) {
  return (await payload.findByID({ collection, id, depth: 0, overrideAccess: true })) as Doc
}

async function start(databaseURL?: string) {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address === 'object')
  const port = address.port
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  base = `http://127.0.0.1:${port}`
  const runtime: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1' }
  if (databaseURL) runtime.DATABASE_URL = databaseURL
  delete runtime.DATABASE_MIGRATION_URL
  delete runtime.POC_FIXTURE_DATABASE_URL
  delete runtime.POC_ADMIN_EMAIL
  delete runtime.POC_ADMIN_PASSWORD
  delete runtime.POC_PREPARE_SCHEMA
  child = spawn(process.execPath, ['server.js'], { cwd: bundle, env: runtime, stdio: 'ignore' })
  for (let attempt = 0; attempt < 100; attempt++) {
    assert.equal(child.exitCode, null, 'O processo standalone foi encerrado.')
    const health = await fetch(base + '/healthz').catch(() => undefined)
    if (health?.ok) {
      assert.deepEqual(await health.json(), { status: 'ok' })
      return
    }
    await delay(50)
  }
  assert.fail('O standalone não respondeu ao health check.')
}

async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const running = child
  const exited = once(running, 'exit')
  running.kill('SIGTERM')
  const forceStop = setTimeout(() => running.kill('SIGKILL'), 2500)
  try {
    await exited
  } finally {
    clearTimeout(forceStop)
  }
}

const approvedAgenda = { categoria: 1, organizador: 'Organização fictícia', situacao: 'confirmado', periodo: { inicio: { ano: 2026 } } }

before(async () => {
  await assertDisposableDatabase()
  const { default: config } = await import('../src/payload.config.ts')
  payload = await getPayload({ config })
  assert.equal((await payload.count({ collection: 'users', overrideAccess: true })).totalDocs, 1, 'Prepare um banco vazio para cada execução.')
  assert.equal((await payload.count({ collection: 'regionais', overrideAccess: true })).totalDocs, 0, 'Prepare um banco vazio para cada execução.')
  bundle = await mkdtemp(join(tmpdir(), 'ospapas-acesso-'))
  await cp('.next/standalone', bundle, { recursive: true })
  await cp('.next/static', join(bundle, '.next/static'), { recursive: true })
  await start()
  geral = await login(POC_ADMIN_EMAIL!, POC_ADMIN_PASSWORD!)
  df = await write('regionais', geral, { nome: 'Brasília fictícia', tipo: 'regional', slug: 'brasilia-experimento' }, true)
  rj = await write('regionais', geral, { nome: 'Rio de Janeiro fictício', tipo: 'regional', slug: 'rio-experimento' }, true)
  for (const [nome, regional] of [['brasilia-1', df.id], ['brasilia-2', df.id], ['rio', rj.id]] as const) {
    await write('users', geral, { nome: 'Operador fictício', email: regionEmail(nome), password, perfil: 'regional', regional }, true)
  }
  brasilia = await login(regionEmail('brasilia-1'))
  brasilia2 = await login(regionEmail('brasilia-2'))
  rio = await login(regionEmail('rio'))
  membroDF = await write('membros', brasilia, { patente: 2, ordem: 0, titulo: 'Integrante Brasília' }, true)
  membroRJ = await write('membros', rio, { patente: 2, ordem: 0, titulo: 'Integrante Rio' }, true)
  agendaDF = await write('agenda', brasilia, { ...approvedAgenda, titulo: 'Compromisso Brasília', _status: 'published' }, true)
  agendaRJ = await write('agenda', rio, { ...approvedAgenda, titulo: 'Compromisso Rio', _status: 'published' }, true)
  eventoDF = await write('eventos', brasilia, { titulo: 'Evento Brasília', compromisso: agendaDF.id }, true)
  eventoRJ = await write('eventos', rio, { titulo: 'Evento Rio', compromisso: agendaRJ.id }, true)
  nacional = await write('agenda', geral, { ...approvedAgenda, titulo: 'Compromisso nacional', _status: 'published' }, true)
  await write('eventos', geral, { titulo: 'Evento nacional', compromisso: nacional.id }, true)
  diretor = await write('diretoria', geral, { cargo: 'Diretor fictício', ordem: 0, nomePublico: 'Nome nacional aprovado', membro: membroDF.id }, true)
})

after(async () => {
  await stop()
  closeStorage()
  await payload?.destroy()
  if (bundle) await rm(bundle, { recursive: true, force: true })
})

test('Painel HTTP disponível e conteúdo administrativo recusado sem sessão', async () => {
  const panel = await fetch(base + '/admin')
  assert.equal(panel.status, 200)
  assert.match(await panel.text(), /login/i)
  for (const path of ['regionais', 'membros', 'agenda?draft=true', 'agenda/versions', 'eventos', 'diretoria', 'users']) {
    await denied(await api(path))
  }
  await denied(await api('users', undefined, 'POST', { email: regionEmail('anonimo'), password, perfil: 'geral' }))
})

test('Geral vê todas as unidades, e dois administradores da mesma unidade compartilham escopo', async () => {
  assert.equal((await json<Page>(await api('regionais', geral))).totalDocs, 2)
  for (const session of [brasilia, brasilia2]) {
    const result = await json<Page>(await api('regionais?depth=2', session))
    assert.deepEqual(result.docs.map(({ id }) => id), [df.id])
    await denied(await api(`regionais/${rj.id}`, session))
    assert.equal((await json<Doc>(await api(`membros/${membroDF.id}`, session))).id, membroDF.id)
  }
  assert.equal((await json<Doc>(await api(`regionais/${rj.id}`, rio))).id, rj.id)
})

test('Minha Sede aceita os seis campos e rejeita alterações protegidas sem gravação parcial', async () => {
  const data = {
    sobre: 'Descrição fictícia', whatsapp: '+5561000000000', instagram: '@regional_experimental',
    endereco: 'Endereço fictício', localizacao: 'https://example.invalid/mapa', capa: 'capa-ficticia',
  }
  await write(`regionais/${df.id}`, brasilia, { ...data, nome: df.nome, tipo: df.tipo, cidade: '', estado: '' })
  const current = await persisted('regionais', df.id)
  for (const [key, value] of Object.entries(data)) assert.equal(current[key], value)
  for (const [key, value] of Object.entries({
    nome: 'Outro nome', tipo: 'sede', cidade: 'Outra cidade', estado: 'RJ', slug: 'outro', ordem: 5, ativo: false,
  })) {
    await denied(await api(`regionais/${df.id}`, brasilia, 'PATCH', { [key]: value, sobre: 'Alteração que deve ser descartada' }), [403])
  }
  await denied(await api(`regionais/${rj.id}`, brasilia, 'PATCH', { sobre: 'Outra unidade' }))
  await denied(await api('regionais', brasilia, 'POST', { nome: 'Outra unidade', tipo: 'regional', slug: 'outra' }))
  assert.deepEqual(await persisted('regionais', df.id), current)
  assert.notEqual((await persisted('regionais', rj.id)).sobre, 'Outra unidade')
})

test('Listas filtradas, contagens e paginação usam a mesma restrição de titularidade', async () => {
  for (const [collection, own, other] of [
    ['membros', membroDF, membroRJ], ['agenda', agendaDF, agendaRJ], ['eventos', eventoDF, eventoRJ],
  ] as const) {
    const page = await json<Page>(await api(`${collection}?limit=1&depth=0`, brasilia))
    assert.deepEqual(page.docs.map(({ id }) => id), [own.id])
    assert.equal(page.totalDocs, 1)
    assert.equal(page.totalPages, 1)
    const filtered = `where[id][equals]=${other.id}`
    assert.equal((await json<Page>(await api(`${collection}?${filtered}`, brasilia))).totalDocs, 0)
    assert.equal((await json<{ totalDocs: number }>(await api(`${collection}/count?${filtered}`, brasilia))).totalDocs, 0)
    await denied(await api(`${collection}/${other.id}`, brasilia))
  }
  await denied(await api(`agenda/${nacional.id}`, brasilia))
  await denied(await api(`agenda/${nacional.id}`, brasilia, 'PATCH', { titulo: 'Sem permissão' }))
  assert.equal((await persisted('agenda', nacional.id)).titulo, 'Compromisso nacional')
})

test('Backend deriva a unidade e reserva a transferência individual de membros ao Geral', async () => {
  assert.equal((await persisted('membros', membroDF.id)).regional, df.id)
  await denied(await api('membros', brasilia, 'POST', { titulo: 'Atribuição conflitante', regional: rj.id }), [403])
  await denied(await api(`membros/${membroDF.id}`, brasilia, 'PATCH', { regional: rj.id }), [403])
  const member = await write('membros', brasilia, { patente: 2, ordem: 0, titulo: 'Integrante para transferência' }, true)
  await write(`membros/${member.id}`, geral, { regional: rj.id })
  assert.equal((await persisted('membros', member.id)).regional, rj.id)
  await denied(await api(`membros/${member.id}`, brasilia))
  assert.equal((await json<Doc>(await api(`membros/${member.id}`, rio))).id, member.id)
})

test('Atualização em lote atua sobre o escopo autorizado e exclusão permanente é negada', async () => {
  const previous = await persisted('eventos', eventoRJ.id)
  const result = await json<{ docs: Doc[] }>(await api(
    `eventos?where[id][in]=${eventoDF.id},${eventoRJ.id}`, brasilia, 'PATCH', { ativo: false },
  ))
  assert.deepEqual(result.docs.map(({ id }) => id), [eventoDF.id])
  assert.equal((await persisted('eventos', eventoDF.id)).ativo, false)
  assert.deepEqual(await persisted('eventos', eventoRJ.id), previous)
  await write(`eventos/${eventoDF.id}`, brasilia, { ativo: true })
  assert.equal((await persisted('eventos', eventoDF.id)).ativo, true)
  await denied(await api(`eventos/${eventoDF.id}`, brasilia, 'DELETE'))
  await denied(await api('eventos?where[id][exists]=true', geral, 'DELETE'))
  await denied(await api('membros?where[id][exists]=true', brasilia, 'PATCH', { regional: rj.id }), [403])
  assert.equal((await persisted('membros', membroDF.id)).regional, df.id)
  assert.equal((await persisted('eventos', eventoDF.id)).id, eventoDF.id)
})

test('Relacionamentos só aceitam entidades acessíveis do mesmo âmbito', async () => {
  const shallow = await json<Doc>(await api(`eventos/${eventoDF.id}?depth=0`, brasilia))
  assert.equal(shallow.compromisso, agendaDF.id)
  const deep = await json<Doc>(await api(`eventos/${eventoDF.id}?depth=2`, brasilia))
  assert.equal((deep.compromisso as Doc).id, agendaDF.id)
  assert.equal(((deep.compromisso as Doc).regional as Doc).id, df.id)
  const previous = await persisted('eventos', eventoDF.id)
  for (const target of [agendaRJ.id, nacional.id, { id: agendaRJ.id, titulo: 'Outro título' }]) {
    await denied(await api(`eventos/${eventoDF.id}`, brasilia, 'PATCH', { compromisso: target }), [403])
  }
  await denied(await api(`eventos/${eventoDF.id}`, geral, 'PATCH', { compromisso: agendaRJ.id }), [403])
  assert.deepEqual(await persisted('eventos', eventoDF.id), previous)
  assert.equal((await persisted('agenda', agendaRJ.id)).titulo, 'Compromisso Rio')
})

test('Diretoria é nacional e mantém uma cópia independente dos dados regionais', async () => {
  await denied(await api(`diretoria/${diretor.id}?depth=2`, brasilia))
  await denied(await api(`diretoria/${diretor.id}`, brasilia, 'PATCH', { nomePublico: 'Nome regional' }))
  await write(`membros/${membroDF.id}`, brasilia, { titulo: 'Nome regional revisado' })
  const board = await json<Doc>(await api(`diretoria/${diretor.id}?depth=2`, geral))
  assert.equal(board.nomePublico, 'Nome nacional aprovado')
  assert.equal(board.membro, membroDF.id)
  await write(`diretoria/${diretor.id}`, geral, { nomePublico: 'Revisão autorizada pelo Geral' })
  assert.equal((await persisted('diretoria', diretor.id)).nomePublico, 'Revisão autorizada pelo Geral')
})

test('Regional cria e publica rascunho sem aprovação central', async () => {
  const draft = await write('agenda?draft=true', brasilia, { titulo: 'Rascunho Brasília', _status: 'draft' }, true)
  assert.equal(draft._status, 'draft')
  assert.equal((await json<Doc>(await api(`agenda/${draft.id}?draft=true`, brasilia2))).titulo, 'Rascunho Brasília')
  await denied(await api(`agenda/${draft.id}?draft=true`, rio))
  await denied(await api(`agenda/${draft.id}?draft=true`))
  const published = await write(`agenda/${draft.id}`, brasilia, { ...approvedAgenda, titulo: 'Publicado Brasília', _status: 'published' })
  assert.equal(published._status, 'published')
  assert.equal((await persisted('agenda', draft.id)).titulo, 'Publicado Brasília')
})

test('Histórico e restauração usam o escopo vigente e restauração só produz rascunho', async () => {
  const initial = await json<Page>(await api(`agenda/versions?where[parent][equals]=${agendaDF.id}`, brasilia))
  const foreign = await json<Page>(await api(`agenda/versions?where[parent][equals]=${agendaRJ.id}`, rio))
  const original = initial.docs[0].id
  const other = foreign.docs[0].id
  assert.equal((await json<Page>(await api(`agenda/versions?where[parent][equals]=${agendaRJ.id}`, brasilia))).totalDocs, 0)
  const access = { req: await local(brasilia), overrideAccess: false as const, depth: 0 }
  assert.equal((await payload.findVersionByID({ collection: 'agenda', id: String(original), ...access })).id, original)
  await assert.rejects(payload.findVersionByID({ collection: 'agenda', id: String(other), ...access }))
  await denied(await api(`agenda/versions/${other}`, brasilia))
  await denied(await api(`agenda/versions/${other}?draft=true`, brasilia, 'POST'))
  await denied(await api(`agenda/${agendaDF.id}?draft=true`, brasilia, 'PATCH', { regional: rj.id }), [403])
  await write(`agenda/${agendaDF.id}`, brasilia, { titulo: 'Versão nova', _status: 'published' })
  await denied(await api(`agenda/versions/${original}`, brasilia, 'POST'), [400])
  await denied(await api(`agenda/${agendaDF.id}`, geral, 'PATCH', { regional: rj.id }), [403])
  await json(await api(`agenda/versions/${original}?draft=true`, brasilia2, 'POST'))
  const draft = await json<Doc>(await api(`agenda/${agendaDF.id}?draft=true&depth=0`, brasilia))
  assert.equal(draft.titulo, 'Compromisso Brasília')
  assert.equal(draft._status, 'draft')
  assert.equal(draft.regional, df.id)
  assert.equal((await persisted('agenda', agendaDF.id)).titulo, 'Versão nova')
  assert.equal((await persisted('agenda', agendaRJ.id)).regional, rj.id)
})

test('Local API com contexto autenticado aplica filtros, população e autorização de escrita', async () => {
  const req = await local(brasilia)
  const access = { req, overrideAccess: false as const }
  const list = await payload.find({ collection: 'eventos', depth: 2, ...access })
  assert.deepEqual(list.docs.map(({ id }) => id), [eventoDF.id])
  assert.equal(list.docs[0].compromisso.id, agendaDF.id)
  assert.equal((await payload.count({ collection: 'eventos', ...access })).totalDocs, 1)
  await assert.rejects(payload.findByID({ collection: 'membros', id: membroRJ.id, ...access }))
  await assert.rejects(payload.update({ collection: 'membros', id: membroRJ.id, data: { titulo: 'Outro membro' }, ...access }))
  await assert.rejects(payload.delete({ collection: 'membros', id: membroDF.id, ...access }))
  assert.equal((await persisted('membros', membroRJ.id)).titulo, 'Integrante Rio')
  const result = await payload.update({ collection: 'membros', id: membroDF.id, data: { patente: 3 }, ...access })
  assert.equal(result.patente, 3)
})

test('catálogos oficiais são estáveis, autorizados por perfil e mantêm vínculos desativados', async () => {
  const categories = await json<Page>(await api('categoriasAtividades?limit=100', brasilia))
  assert.deepEqual(categories.docs.map(doc => doc.nome), [
    'Sede Aberta', 'Bate e Volta', 'Encontro Nacional', 'Encontro Motociclístico', 'Aniversário',
    'Confraternização', 'Ação Social', 'Inauguração', 'Outros',
  ])
  assert.ok(categories.docs.every(doc => doc.ativo && doc.agenda && doc.eventos))
  const types = await json<Page>(await api('tiposFilantropia?limit=100', geral))
  assert.deepEqual(types.docs.map(doc => doc.nome), [
    'Doação de alimentos', 'Doação de roupas e agasalhos', 'Doação de materiais de higiene', 'Doação de brinquedos',
    'Doação de materiais escolares', 'Doação financeira', 'Campanha de arrecadação', 'Visita solidária',
    'Inclusão e lazer', 'Trabalho voluntário', 'Doação de sangue', 'Outros',
  ])
  const ranks = await json<Page>(await api('patentes?limit=100', geral))
  assert.deepEqual(ranks.docs.slice(0, 5).map(doc => doc.nome), ['Nômade', 'Cardeal', 'Bispo', 'Bispa', 'Padre'])
  await denied(await api('tiposFilantropia', brasilia))
  const category = await write('categoriasAtividades', geral, { nome: 'Categoria de teste', codigo: 'teste_aplicabilidade' }, true)
  const path = `categoriasAtividades/${category.id}`
  const agenda = await write('agenda?draft=true', brasilia, { titulo: 'Compromisso de catálogo', categoria: category.id }, true)
  await denied(await api(path, brasilia, 'PATCH', { ativo: false }))
  await denied(await api(path, geral, 'PATCH', { codigo: 'mutacao' }), [403])
  await denied(await api(path, geral, 'DELETE'))
  await write(path, geral, { ativo: false })
  await denied(await api('agenda?draft=true', brasilia, 'POST', { titulo: 'Novo', categoria: category.id }), [400])
  assert.equal((await write(`agenda/${agenda.id}?draft=true`, brasilia, { local: 'Local revisto' })).categoria, category.id)
  await write(path, geral, { ativo: true, eventos: false })
  await denied(await api('eventos', brasilia, 'POST', { titulo: 'Novo', categoria: category.id }), [400])
  await write(path, geral, { eventos: true })
  await write('eventos', brasilia, { titulo: 'Novo', categoria: category.id }, true)
})

test('Agenda preserva situações explícitas e rascunhos, e Eventos reaproveitam compromisso uma vez no mesmo âmbito', async () => {
  const draft = await write('agenda?draft=true', brasilia, {}, true)
  const path = `agenda/${draft.id}`
  await denied(await api(path, brasilia, 'PATCH', { _status: 'published' }), [400])
  await denied(await api(path + '?draft=true', brasilia, 'PATCH', { linkMapa: 'javascript:void(0)' }), [400])
  await denied(await api(path + '?draft=true', brasilia, 'PATCH', { horario: '24:00' }), [400])
  for (const situation of ['a_confirmar', 'confirmado', 'adiado', 'cancelado', 'realizado']) {
    const date = situation === 'adiado' ? { indefinido: true, previsao: { ano: 2029 } } : { inicio: { ano: 1988 } }
    assert.equal((await write(path, brasilia, {
      ...approvedAgenda, titulo: 'Reunião fictícia', descricao: 'Descrição fictícia', local: 'Local fictício',
      periodo: date, horario: '01:30', situacao: situation, _status: 'published', destaque: true,
    })).situacao, situation)
  }
  const eventCount = (await json<Page>(await api('eventos', brasilia))).totalDocs
  await denied(await api('eventos', rio, 'POST', { reaproveitarCompromisso: draft.id }), [403])
  await denied(await api(`agenda/${nacional.id}`, brasilia, 'PATCH', { destaque: true }), [403, 404])
  const responses = await Promise.all([1, 2].map(() => api('eventos', brasilia, 'POST', { reaproveitarCompromisso: draft.id })))
  assert.equal(responses.filter(response => response.status === 201).length, 1)
  await denied(responses.find(response => response.status !== 201)!, [400, 409])
  const event = (await json<{ doc: Doc }>(responses.find(response => response.status === 201)!, 201)).doc
  assert.equal((event.compromisso as Doc).id, draft.id)
  assert.equal(event.titulo, 'Reunião fictícia')
  assert.equal(event.local, 'Local fictício')
  assert.deepEqual(event.periodo, { inicio: { ano: 1988 } })
  assert.equal((await json<Page>(await api('eventos', brasilia))).totalDocs, eventCount + 1)
  await write(path, brasilia, { titulo: 'Origem revisada', _status: 'published' })
  assert.equal((await json<Doc>(await api(`eventos/${event.id}`, brasilia))).titulo, event.titulo)
  await denied(await api(`eventos/${event.id}/validar-publicacao`, brasilia, 'POST'), [400])
  await write('eventos', brasilia, {}, true)
})

test('Filantropia é privada do Geral e exige nova confirmação quando os indicadores mudam', async () => {
  const fields = { titulo: 'Ação fictícia', cidade: 'Cidade fictícia', estado: 'DF', descricao: 'Ação histórica fictícia',
    apresentacao: 'historica', periodo: { inicio: { ano: 1975 } }, regional: df.id, responsabilidadeRegional: true,
    tiposAcao: [{ tipo: 1 }, { tipo: 2 }],
  }
  const action = await write('filantropia', geral, { ...fields, regional: undefined }, true)
  const path = `filantropia/${action.id}`
  const validate = (user = geral) => api(path + '/validar-publicacao', user, 'POST')
  await denied(await api(path, brasilia))
  await denied(await api(path, brasilia, 'PATCH', { ativo: false }))
  await denied(await api('filantropia', brasilia, 'POST', fields))
  await denied(await validate(brasilia))
  await denied(await validate(), [400])
  await write(path, geral, { regional: df.id })
  assert.ok(action.quantidadeBeneficiarios == null)
  assert.ok(action.publicoAtendidoInstituicao == null)
  await json(await validate())
  await denied(await api(path, geral, 'PATCH', { tiposAcao: [{ tipo: 1 }, { tipo: 1 }] }), [400])
  await denied(await api(path, geral, 'PATCH', { quantidadeBeneficiarios: 0.5 }), [400])
  await write('tiposFilantropia/2', geral, { ativo: false })
  await write(path, geral, { apresentacao: 'recente', tiposAcao: [{ tipo: 1 }, { tipo: 2 }] })
  await denied(await api('filantropia', geral, 'POST', fields), [400])
  await write('tiposFilantropia/2', geral, { ativo: true })
  const evidence = { verificar: true, evidencia: 'confirmacao_interna_ficticia' }
  await write(path, geral, { quantidadeBeneficiarios: 5, publicoAtendidoInstituicao: 280, confirmacao: evidence })
  await json(await validate())
  await write(path, geral, { descricao: 'Revisão editorial sem alterar indicadores' })
  await json(await validate())
  const changed = await write(path, geral, { quantidadeBeneficiarios: 6 })
  assert.equal((changed.confirmacao as Doc).verificadoEm, null)
  assert.equal((changed.confirmacao as Doc).evidencia, null)
  await denied(await validate(), [400])
  await write(path, geral, { quantidadeBeneficiarios: 5 })
  await denied(await validate(), [400])
  await write(path, geral, { confirmacao: evidence })
  await json(await validate())
  await write(path, geral, { quantidadeBeneficiarios: null })
  await denied(await validate(), [400])
  await write(path, geral, { quantidadeBeneficiarios: 5 })
  await denied(await validate(), [400])
  await write(path, geral, { quantidadeBeneficiarios: 7, confirmacao: evidence })
  await json(await validate())
  const { rows: [invalidation] } = await mediaPool(payload).query(`
    SELECT anterior, novo, operador, regional, correlacao FROM poc_audit
    WHERE entidade = 'filantropia' AND registro = $1 AND novo->>'quantidade_beneficiarios' = '6'
  `, [String(action.id)])
  assert.equal(invalidation.anterior.quantidade_beneficiarios, 5)
  assert.ok(invalidation.anterior.confirmacao_verificado_em)
  assert.equal(invalidation.novo.confirmacao_verificado_em, null)
  assert.equal(invalidation.operador, geral.user.id)
  assert.equal(invalidation.regional, df.id)
  assert.ok(invalidation.correlacao)
  const audit = await json<{ eventos: object[] }>(await api('auditoria', geral))
  assert.doesNotMatch(JSON.stringify(audit), /confirmacao_interna_ficticia/)
  const regionalAudit = await json<{ eventos: { entidade: string }[] }>(await api('auditoria', brasilia))
  assert.ok(regionalAudit.eventos.every(row => !row.entidade.startsWith('filantropia')))
})

async function mediaFixture(label: string, bytes: Buffer, regional?: number, video = false) {
  const asset = await json<{ id: number; uuid: string }>(await api('midias/reserva', geral, 'POST', {
    arquivo: label, tipo: video ? 'video' : 'imagem', tamanho: bytes.length, regional,
  }), 201)
  const uploaded = await fetch(base + `/api/midias/${asset.uuid}/envio`, {
    method: 'PUT', headers: { Authorization: `JWT ${geral.token}` }, body: Uint8Array.from(bytes),
  })
  assert.equal(uploaded.status, 202)
  await workOnce(payload)
  await json(await api(`midias/${asset.uuid}/publicar`, geral, 'POST',
    video ? {} : { alt: 'Imagem sintética para a integração' }))
  return json<Doc>(await api(`midias/${asset.id}?depth=0`, geral))
}

const colorFixture = (background: string) =>
  sharp({ create: { width: 32, height: 24, channels: 3, background } }).png().toBuffer()

test('divulgação de mídia exige verificação explícita por uso, versão e ação', async () => {
  const pool = mediaPool(payload)
  const describe = 'Imagem sintética para a integração'
  const first = await mediaFixture('foto-azul.png', await colorFixture('blue'))
  const second = await mediaFixture('foto-roxa.png', await colorFixture('purple'))
  const assets = [first.id, second.id]
  const event = await write('eventos', geral, {
    categoria: 1, titulo: 'Evento antigo', descricao: 'Evento histórico', periodo: { inicio: { ano: 1976 } },
    capaMidia: assets[0], altNoUso: '   ',
  }, true)
  const eventPath = `eventos/${event.id}`
  await denied(await api(eventPath + '/validar-publicacao', geral, 'POST'), [403])
  await write(eventPath, geral, { altNoUso: describe, galeria: assets.map(midia => ({ midia })) }, false, event.revisaoGaleria)
  await json(await api(eventPath + '/validar-publicacao', geral, 'POST'))
  await denied(await api('eventos', brasilia, 'POST', { galeria: [{ midia: assets[0] }] }), [403])
  const fields = { titulo: 'Ação histórica', cidade: 'Cidade fictícia', estado: 'DF', descricao: 'Descrição fictícia',
    periodo: { inicio: { ano: 1981 } }, apresentacao: 'historica' }
  const action = await write('filantropia', geral, { ...fields, galeria: [{ midia: assets[0] }] }, true)
  const path = `filantropia/${action.id}`
  let current = action
  const edit = async (data: object) => current = await write(path, geral, data, false, current.revisaoGaleria)
  const validate = () => api(path + '/validar-publicacao', geral, 'POST')
  await denied(await validate(), [400])
  const item = (action.galeria as Doc[])[0]
  await denied(await api(path, geral, 'PATCH', { regional: df.id }, current.revisaoGaleria), [403])
  const grant = { situacao: 'autorizada', finalidade: 'site_institucional', verificar: true, evidencia: 'uso_interno_ficticio' }
  await edit({ galeria: [{ id: item.id, midia: assets[0], divulgacao: grant }] })
  await json(await validate())
  const recorded = (await json<Doc>(await api(path, geral))).galeria as Doc[]
  await pool.query("UPDATE midias SET otimizado = 'fixture/nova-versao' WHERE id = $1", [assets[0]])
  await denied(await validate(), [400])
  await pool.query('UPDATE midias SET otimizado=$2 WHERE id=$1', [assets[0], first.otimizado])
  await denied(await validate(), [400])
  const invalidatedVersion = await edit({ galeria: [{ id: item.id, midia: assets[0] }] })
  assert.equal(((invalidatedVersion.galeria as Doc[])[0].divulgacao as Doc).situacao, 'pendente')
  await edit({ galeria: [{ id: item.id, midia: assets[0], divulgacao: grant }] })
  await json(await validate())
  const clone = await write('filantropia', geral, { ...fields, galeria: [{ midia: assets[0], divulgacao: recorded[0].divulgacao }] }, true)
  await denied(await api(`filantropia/${clone.id}/validar-publicacao`, geral, 'POST'), [400])
  const unchangedGallery = current.galeria
  const editorial = await write(path, geral, { descricao: 'Revisão editorial com mesma divulgação' })
  assert.deepEqual(editorial.galeria, unchangedGallery)
  current = editorial
  await json(await validate())
  await edit({ galeria: [{ id: item.id, midia: assets[0], altNoUso: describe }] })
  await json(await validate())
  await edit({ galeria: [{ id: item.id, midia: assets[1] }] })
  await denied(await validate(), [400])
  await edit({ galeria: [{ id: item.id, midia: assets[0] }] })
  await denied(await validate(), [400])
  await edit({ galeria: [{ id: item.id, midia: assets[1], divulgacao: grant }] })
  await json(await validate())
  await edit({ galeria: [{ id: item.id, midia: assets[1], divulgacao: { situacao: 'revogada' } }] })
  await denied(await validate(), [400])
  const edited = await edit({
    galeria: [{ id: item.id, midia: assets[1], altNoUso: describe, divulgacao: { situacao: 'autorizada', finalidade: 'site_institucional' } }],
  })
  assert.equal(((edited.galeria as Doc[])[0].divulgacao as Doc).situacao, 'revogada')
  await denied(await validate(), [400])
  await edit({ galeria: [{ id: item.id, midia: assets[1], divulgacao: grant }] })
  await json(await validate())
  const { rows: [revocation] } = await pool.query(`
    SELECT novo, operador, correlacao FROM poc_audit WHERE entidade = 'filantropia_galeria'
      AND registro = $1 AND novo->>'divulgacao_situacao' = 'revogada'
  `, [String(action.id)])
  assert.equal(revocation.novo.id, item.id)
  assert.equal(revocation.novo.divulgacao_verificador_id, null)
  assert.equal(revocation.operador, geral.user.id)
  assert.ok(revocation.correlacao)
  const audit = await json<{ eventos: object[] }>(await api('auditoria', geral))
  assert.doesNotMatch(JSON.stringify(audit), /uso_interno_ficticio|divulgacao_assinatura|divulgacao_evidencia/)
})

test('troca de pôster, finalidade ou contexto invalida a autorização da galeria', async () => {
  const target = join(bundle, 'video-de-teste.mp4')
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=32x32:rate=10',
    '-t', '1', '-threads', '2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', target])
  const video = await mediaFixture('video.mp4', await readFile(target), df.id, true)
  const firstPoster = await mediaFixture('poster-a.png', await colorFixture('red'), df.id)
  const secondPoster = await mediaFixture('poster-b.png', await colorFixture('green'), df.id)
  const action = await write('filantropia', geral, {
    titulo: 'Contexto fictício', cidade: 'Cidade fictícia', estado: 'DF', descricao: 'Ação com vídeo',
    periodo: { inicio: { ano: 1981 } }, apresentacao: 'historica', regional: df.id,
    galeria: [{ midia: video.id, poster: firstPoster.id }],
  }, true)
  const path = `filantropia/${action.id}`
  const validate = () => api(path + '/validar-publicacao', geral, 'POST')
  const { id } = (action.galeria as Doc[])[0]
  const grant = { situacao: 'autorizada', finalidade: 'site_institucional', verificar: true, evidencia: 'poster_verificado' }
  let current = action
  const edit = async (data: object) => current = await write(path, geral, data, false, current.revisaoGaleria)
  const save = (poster: number, divulgacao?: object) => edit({ galeria: [{ id, midia: video.id, poster, divulgacao }] })

  await save(firstPoster.id, grant)
  await json(await validate())
  const pool = mediaPool(payload)
  await pool.query("UPDATE midias SET otimizado='fixture/poster-transitorio' WHERE id=$1", [firstPoster.id])
  await pool.query('UPDATE midias SET otimizado=$2 WHERE id=$1', [firstPoster.id, firstPoster.otimizado])
  await denied(await validate(), [400])
  await save(firstPoster.id, grant)
  await json(await validate())
  await save(secondPoster.id)
  await denied(await validate(), [400])
  await save(firstPoster.id)
  await denied(await validate(), [400])
  await save(firstPoster.id, grant)
  await json(await validate())
  await save(firstPoster.id, { finalidade: null })
  await denied(await validate(), [400])
  await save(firstPoster.id, { finalidade: 'site_institucional' })
  await denied(await validate(), [400])
  await save(firstPoster.id, grant)
  await denied(await api(path, geral, 'PATCH', { responsabilidadeRegional: true }), [428])
  await json(await validate())
  await edit({ responsabilidadeRegional: true })
  await denied(await validate(), [400])
  await edit({ responsabilidadeRegional: false })
  await denied(await validate(), [400])
  await save(firstPoster.id, grant)
  await json(await validate())

  const event = await write('eventos', geral, { titulo: 'Galeria mista com pôster contextual', regional: df.id,
    videoMidia: video.id, galeria: [{ midia: video.id, poster: secondPoster.id }, { midia: firstPoster.id, altNoUso: 'Alt da galeria' }],
  }, true)
  const eventPath = `eventos/${event.id}`
  const entries = event.galeria as Doc[]
  const first = { id: entries[0].id, midia: video.id, poster: secondPoster.id }
  const second = { id: entries[1].id, midia: firstPoster.id, altNoUso: 'Alt da galeria' }
  await denied(await api(eventPath, geral, 'PATCH', { galeria: [first, first] }), [400])
  await denied(await api('eventos', geral, 'POST', { titulo: 'Outro contexto', regional: df.id, galeria: [first] }), [400])
  const reordered = await write(eventPath, geral, { galeria: [second, first] }, false, event.revisaoGaleria)
  assert.deepEqual((reordered.galeria as Doc[]).map(row => row.id), [second.id, first.id])
  assert.equal(reordered.videoMidia, video.id)
  assert.equal((await json<Doc>(await api(`midias/${video.id}?depth=0`, geral))).posterior, video.posterior)
  assert.equal((await json<Doc>(await api(`midias/${firstPoster.id}?depth=0`, geral))).alt, firstPoster.alt)
  const seenBySecond = await json<Doc>(await api(eventPath, brasilia2))
  assert.equal(seenBySecond.revisaoGaleria, reordered.revisaoGaleria)
  await denied(await api(eventPath, brasilia2, 'PATCH', { galeria: [first] }, event.revisaoGaleria), [409])
  const contenders = await Promise.all(['Alt de uma edição', 'Alt de outra edição'].map((altNoUso, index) =>
    api(eventPath, index === 0 ? brasilia : brasilia2, 'PATCH', { galeria: [{ ...second, altNoUso }, first] }, seenBySecond.revisaoGaleria)))
  assert.deepEqual(contenders.map(response => response.status).sort(), [200, 409])
  const winner = (await json<{ doc: Doc }>(contenders.find(response => response.ok)!)).doc
  await Promise.all(contenders.filter(response => !response.ok).map(response => response.body?.cancel()))
  await denied(await api(eventPath, brasilia2, 'PATCH', { galeria: [first] }, seenBySecond.revisaoGaleria), [409])
  await denied(await api(eventPath, brasilia2, 'PATCH', { galeria: [first], revisaoGaleria: winner.revisaoGaleria }), [428])
  const preserved = await json<Doc>(await api(eventPath, brasilia2))
  assert.deepEqual(preserved.galeria, winner.galeria)
  assert.equal(preserved.revisaoGaleria, winner.revisaoGaleria)
  await pool.query('UPDATE eventos_galeria SET alt_no_uso=$1 WHERE id=$2', ['Alteração SQL autorizada de teste', second.id])
  const sameTimestamp = await json<Doc>(await api(eventPath, brasilia2))
  assert.equal(sameTimestamp.updatedAt, preserved.updatedAt)
  assert.notEqual(sameTimestamp.revisaoGaleria, preserved.revisaoGaleria)
  await denied(await api(eventPath, brasilia2, 'PATCH', { galeria: [first] }, preserved.revisaoGaleria), [409])
  const other = await write('eventos', geral, { titulo: 'Outro contexto para galeria', regional: df.id }, true)
  await write(eventPath, geral, { galeria: [second] }, false, sameTimestamp.revisaoGaleria)
  await assert.rejects(mediaPool(payload).query(
    'INSERT INTO eventos_galeria (_parent_id,_order,id,midia_id,poster_id) VALUES ($1,1,$2,$3,$4)',
    [other.id, first.id, first.midia, first.poster]), { code: '23514' })
})

test('utilização de galeria conserva identidade na ordenação e exige nova autorização na reinclusão', async () => {
  const one = await mediaFixture('identidade-verde.png', await colorFixture('#157938'))
  const two = await mediaFixture('identidade-amarela.png', await colorFixture('#ddcb24'))
  const action = await write('filantropia', geral, {
    titulo: 'Ação para identidade', cidade: 'Brasília', estado: 'DF', descricao: 'Ação de teste',
    apresentacao: 'historica', periodo: { inicio: { ano: 2026 } },
    galeria: [{ midia: one.id }, { midia: two.id }],
  }, true)
  const path = `filantropia/${action.id}`
  const gallery = action.galeria as Doc[]
  const grant = { situacao: 'autorizada', finalidade: 'site_institucional', verificar: true, evidencia: 'referencia_privada' }
  const row = (item: Doc, divulgacao?: object) => ({ id: item.id, midia: item.midia, divulgacao })
  let current = await write(path, geral, { galeria: [row(gallery[0], grant), row(gallery[1], grant)] }, false, action.revisaoGaleria)
  const edit = async (data: object) => current = await write(path, geral, data, false, current.revisaoGaleria)
  const query = async () => {
    const { rows } = await mediaPool(payload).query(`
      SELECT u.id,u.item,u.revisao,a.estado,a.autorizacao
      FROM midias_uso_atual u,LATERAL public.poc_estado_uso_midia(u.id,'site_institucional') a
      WHERE u.entidade='filantropia' AND u.registro=$1 ORDER BY u.item
    `, [action.id])
    return rows
  }
  const original = await query()
  assert.equal(original.length, 2)
  assert.ok(original.every(entry => entry.estado === 'vigente'))
  const reviewerAccount = await write('users', geral, { nome: 'Geral para revisão da galeria', email: regionEmail('geral-galeria'), password, perfil: 'geral' }, true)
  const reviewer = await login(regionEmail('geral-galeria'))
  current = await json<Doc>(await api(path, geral))
  const observed = await json<Doc>(await api(path, reviewer))
  assert.equal(observed.revisaoGaleria, current.revisaoGaleria)
  await edit({ galeria: [row(gallery[1]), row(gallery[0])] })
  const stale = { galeria: [row(gallery[0], { situacao: 'revogada' })] }
  await denied(await api(path, reviewer, 'PATCH', stale, observed.revisaoGaleria), [409])
  await denied(await api(path, reviewer, 'PATCH', stale), [428])
  await denied(await api(path, reviewer, 'PATCH', { responsabilidadeRegional: true }, observed.revisaoGaleria), [409])
  assert.deepEqual((await json<Doc>(await api(path, reviewer))).galeria, current.galeria)
  assert.deepEqual((current.galeria as Doc[]).map(item => item.id), [gallery[1].id, gallery[0].id])
  assert.deepEqual(await query(), original)
  await write(`users/${reviewerAccount.id}`, geral, { ativo: false })
  await edit({ galeria: [row(gallery[1])] })
  await edit({ galeria: [row(gallery[0]), row(gallery[1])] })
  const reinserted = (await query()).find(entry => entry.item === gallery[0].id)
  assert.equal(reinserted.id, original.find(entry => entry.item === gallery[0].id)?.id)
  assert.equal(reinserted.estado, 'invalidada')
  await denied(await api(path + '/validar-publicacao', geral, 'POST'), [400])
  await edit({ galeria: [row(gallery[0], grant), row(gallery[1])] })
  await json(await api(path + '/validar-publicacao', geral, 'POST'))
  assert.notEqual((await query()).find(entry => entry.item === gallery[0].id)?.autorizacao, reinserted.autorizacao)
  assert.doesNotMatch(JSON.stringify(await query()), /referencia_privada/)
})

test('auditoria registra alterações editoriais isoladas e omite URLs privadas e evidências', async () => {
  const agenda = await write('agenda', brasilia, approvedAgenda, true)
  const event = await write('eventos', brasilia, {}, true)
  const action = await write('filantropia', geral, { regional: df.id }, true)
  const pool = mediaPool(payload)
  const correlations = new Set<string>()
  for (const spec of [
    { domain: 'agenda', doc: agenda, user: brasilia, fields: ['titulo', 'organizador', 'descricao', 'local'] },
    { domain: 'eventos', doc: event, user: brasilia, fields: ['titulo', 'descricao', 'local', 'cidade', 'estado'] },
    { domain: 'filantropia', doc: action, user: geral,
      fields: ['titulo', 'descricao', 'cidade', 'estado', 'instituicao', 'responsabilidadeRegional'] },
  ]) {
    const path = `${spec.domain}/${spec.doc.id}`
    for (const field of spec.fields) {
      const name = field === 'responsabilidadeRegional' ? 'responsabilidade_regional' : field
      const previous = field === 'responsabilidadeRegional' ? false : `${field} anterior`
      const value = field === 'responsabilidadeRegional' ? true : `${field} revisado`
      await write(path, spec.user, { [field]: previous })
      await write(path, spec.user, { [field]: value })
      const { rows: [row] } = await pool.query(`
        SELECT anterior, novo, operador, regional, correlacao FROM poc_audit
        WHERE entidade = $1 AND registro = $2 AND anterior->$3::text = $4::jsonb AND novo->$3::text = $5::jsonb
      `, [spec.domain, String(spec.doc.id), name, JSON.stringify(previous), JSON.stringify(value)])
      assert.ok(row, `Auditoria de ${spec.domain}.${name}`)
      assert.equal(row.operador, spec.user.user.id)
      assert.equal(row.regional, df.id)
      assert.ok(row.correlacao)
      assert.ok(!correlations.has(row.correlacao))
      correlations.add(row.correlacao)
      assert.deepEqual(Object.keys(row.novo).filter(key => JSON.stringify(row.anterior[key]) !== JSON.stringify(row.novo[key])), [name])
    }
  }
  const link = 'https://example.invalid/arquivo-privado?token=chave_ficticia'
  await write(`agenda/${agenda.id}`, brasilia, { linkExterno: link, linkMapa: link })
  const { rows } = await pool.query("SELECT anterior, novo FROM poc_audit WHERE entidade = 'agenda' AND registro = $1", [String(agenda.id)])
  assert.doesNotMatch(JSON.stringify(rows), /link_externo|link_mapa|chave_ficticia|arquivo-privado/)
  const audit = await json<{ eventos: { entidade: string }[] }>(await api('auditoria', brasilia))
  assert.ok(audit.eventos.every(row => !row.entidade.startsWith('filantropia')))
})

test('Conta regional só consulta a si e pode trocar a própria senha', async () => {
  const self = await json<Page>(await api('users', brasilia))
  assert.deepEqual(self.docs.map(({ id }) => id), [brasilia.user.id])
  await denied(await api(`users/${rio.user.id}`, brasilia))
  await denied(await api(`users/${rio.user.id}`, brasilia, 'PATCH', { password }))
  await denied(await api('users/unlock', brasilia, 'POST', { email: regionEmail('rio') }), [403])
  await denied(await api('users', brasilia, 'POST', { email: regionEmail('extra'), password, perfil: 'geral' }))
  const path = `users/${brasilia.user.id}`
  const previous = await persisted('users', brasilia.user.id)
  for (const data of [{ perfil: 'geral' }, { regional: rj.id }, { ativo: false }]) {
    await denied(await api(path, brasilia, 'PATCH', data), [403])
  }
  for (const field of ['perfil', 'regional', 'ativo']) assert.equal((await persisted('users', brasilia.user.id))[field], previous[field])
  const newPassword = randomBytes(24).toString('hex')
  await write(path, brasilia, { password: newPassword, email: previous.email, perfil: previous.perfil, regional: previous.regional })
  brasilia = await login(regionEmail('brasilia-1'), newPassword)
  assert.equal(brasilia.user.id, previous.id)
})

test('Desativação revoga credenciais emitidas, inclusive após reativação', async () => {
  const path = `users/${brasilia2.user.id}`
  await write(path, geral, { ativo: false })
  await denied(await api('membros', brasilia2))
  await denied(await api(path, brasilia2, 'PATCH', { ativo: true }))
  await denied(await api('users/login', undefined, 'POST', { email: regionEmail('brasilia-2'), password }), [401, 403])
  await write(path, geral, { ativo: true })
  await denied(await api('membros', brasilia2))
  brasilia2 = await login(regionEmail('brasilia-2'))
  assert.equal((await json<Page>(await api('regionais', brasilia2))).totalDocs, 1)
})

test('A última conta Geral fica protegida em alterações sequenciais e concorrentes', async t => {
  await denied(await api(`users/${geral.user.id}`, geral, 'PATCH', { ativo: false }), [409])
  await denied(await api(`users/${geral.user.id}`, geral, 'PATCH', { perfil: 'regional', regional: df.id }), [409])
  const email = regionEmail('segundo-geral')
  const second = await write('users', geral, { nome: 'Operador fictício', email, password, perfil: 'geral' }, true)
  const secondSession = await login(email)
  const requests = await Promise.all([local(geral), local(secondSession)])
  const ids = [geral.user.id, second.id]
  const outcomes = await Promise.allSettled(ids.map((id, index) =>
    payload.update({ collection: 'users', id, req: requests[index], overrideAccess: false, data: { ativo: false } }),
  ))
  const completed = outcomes.filter(result => result.status === 'fulfilled').length
  const rejected = outcomes.find(result => result.status === 'rejected')
  const active = (await payload.count({
    collection: 'users', overrideAccess: true, where: { perfil: { equals: 'geral' }, ativo: { equals: true } },
  })).totalDocs
  const { rows: [evidence] } = await mediaPool(payload).query(`
    SELECT (SELECT count(*)::int FROM poc_audit WHERE entidade='users'
      AND registro IN (SELECT id::text FROM unnest($1::int[]) AS id)
      AND resultado='sucesso' AND anterior->>'ativo'='true' AND novo->>'ativo'='false') AS desativacoes_auditadas,
      (SELECT count(*)::int FROM poc_security_intents WHERE entidade='users' AND registro=ANY($1::int[])
        AND estado='concluida') AS intencoes_concluidas,
      (SELECT count(*)::int FROM poc_security_intents WHERE entidade='users' AND registro=ANY($1::int[])
        AND estado='pendente') AS intencoes_pendentes
  `, [ids])
  const reason = rejected?.reason
  const message = [
    'Mantenha pelo menos um Administrador Geral ativo.',
    'As contas gerais foram alteradas simultaneamente. Consulte o estado atual.',
    'Outra mudança de segurança está em andamento.',
    'Mudança de segurança pendente de reconciliação.',
  ].find(value => value === reason?.message)
  t.diagnostic(JSON.stringify({ concluidas: completed, recusa: reason?.status, mensagem: message, gerais_ativos: active, ...evidence }))
  assert.equal(completed, 1)
  assert.equal(active, 1)
  assert.equal(reason?.status, 409)
  assert.deepEqual(evidence, { desativacoes_auditadas: 1, intencoes_concluidas: 1, intencoes_pendentes: 0 })
  if (!(await persisted('users', geral.user.id)).ativo) {
    await write(`users/${geral.user.id}`, secondSession, { ativo: true })
    geral = await login(POC_ADMIN_EMAIL!, POC_ADMIN_PASSWORD!)
  }
  if ((await persisted('users', second.id)).ativo) await write(`users/${second.id}`, geral, { ativo: false })
})

test('Reinício do standalone preserva dados e autorização; pool local permanece limitado', async () => {
  await stop()
  await start()
  assert.equal((await json<Doc>(await api(`eventos/${eventoDF.id}`, brasilia))).id, eventoDF.id)
  await denied(await api(`eventos/${eventoRJ.id}`, brasilia))
  assert.equal((await persisted('membros', membroDF.id)).patente, 3)
  const { pool } = payload.db as unknown as { pool: { options: { max: number }; totalCount: number } }
  assert.equal(pool.options.max, 3)
  assert.ok(pool.totalCount <= 3)
})


test('tipos, página própria, representantes e elegibilidade preservam o escopo da unidade', async () => {
  const national = await write('regionais', geral, {
    nome: 'Sede Nacional fictícia', slug: 'nacional-ficticia', tipo: 'sede',
    latitude: -15.8, longitude: -47.9, whatsapp: '+5561000000000',
  }, true)
  assert.equal(national.paginaPropria, true)
  const subsede = await write('regionais', geral, {
    nome: 'Subsede fictícia', slug: 'subsede-ficticia', tipo: 'subsede',
  }, true)
  assert.equal(subsede.paginaPropria, true)
  const rep = await write('regionais', geral, {
    nome: 'Representação fictícia', slug: 'representacao-ficticia', tipo: 'subsede_representativa',
    representantes: [{ referenciaHistorica: 'Representante histórico fictício' }],
  }, true)
  assert.equal(rep.paginaPropria, false)
  assert.equal((await write(`regionais/${rep.id}`, geral, { paginaPropria: true })).paginaPropria, true)
  await denied(await api('regionais', geral, 'POST', {
    nome: 'Outra Nacional', slug: 'outra-nacional', tipo: 'sede', ativo: false,
  }), [400, 409])
  const profile = { nome: 'Operador organizacional fictício', password, perfil: 'regional' }
  await denied(await api('users', geral, 'POST', {
    ...profile, email: regionEmail('representacao'), regional: rep.id,
  }), [400, 409])
  await denied(await api('users', geral, 'POST', {
    ...profile, perfil: 'geral', email: regionEmail('nacional-incompativel'), regional: national.id,
  }), [400])
  for (const [region, label] of [[national, 'nacional-ficticia'], [subsede, 'subsede-ficticia']] as const) {
    const email = regionEmail(label)
    const me = await write('users', geral, {
      ...profile, email, regional: region.id, criadoPor: rio.user.id, ultimoAcessoEm: '2000-01-01',
    }, true)
    const before = await persisted('users', me.id)
    assert.equal(before.criadoPor, geral.user.id)
    assert.equal(before.ultimoAcessoEm, null)
    const session = await login(email, password)
    assert.ok(Date.parse(String((await persisted('users', me.id)).ultimoAcessoEm)) > Date.UTC(2020, 0))
    await write(`users/${me.id}`, session, { nome: 'Nome próprio atualizado' })
    await denied(await api(`regionais/${rj.id}`, session))
    await denied(await api(`regionais/${region.id}`, session, 'PATCH', { paginaPropria: false }), [403])
    await denied(await api(`regionais/${region.id}`, geral, 'PATCH', { tipo: 'subsede_representativa' }), [400, 409])
    assert.equal((await persisted('regionais', region.id)).tipo, region.tipo)
  }
  assert.equal((await write(`regionais/${rep.id}`, geral, { tipo: 'subsede' })).id, rep.id)
  assert.equal((await persisted('regionais', rep.id)).slug, 'representacao-ficticia')
})

test('dados de unidade aceitam rascunho incompleto e recusam formatos e vínculos inválidos', async () => {
  const unit = await write('regionais', geral, { nome: 'Rascunho', slug: 'rascunho-organizacao', tipo: 'regional' }, true)
  for (const change of [
    { whatsapp: '123' }, { localizacao: 'javascript:alert(1)' }, { instagram: 'https://example.invalid/perfil' },
    { latitude: 90 }, { latitude: -91, longitude: 10 }, { ordem: 1.5 },
    { representantes: [{ membro: membroDF.id }] }, { slug: 'novo-slug' },
  ]) await denied(await api(`regionais/${unit.id}`, geral, 'PATCH', change), [400])
  const result = await write(`regionais/${unit.id}`, geral, { whatsapp: '+55 (61) 90000-0000', instagram: '@unidade' })
  assert.equal(result.linkWhatsApp, 'https://wa.me/5561900000000')
})

test('catálogo oficial, cadastros e reaproveitamento são autorizados e independentes', async () => {
  const { docs } = await json<Page>(await api('patentes', brasilia))
  assert.deepEqual(docs.map(doc => doc.nome), ['Nômade', 'Cardeal', 'Bispo', 'Bispa', 'Padre'])
  await denied(await api('patentes', brasilia, 'POST', { codigo: 'invalida', nome: 'Outra', ordem: 10 }))
  const rank = await write('patentes', geral, { codigo: 'teste', nome: 'Patente de teste', ordem: 10 }, true)
  await denied(await api(`patentes/${rank.id}`, geral, 'PATCH', { codigo: 'outro' }), [400])
  await denied(await api('patentes', geral, 'POST', { codigo: 'teste', nome: 'Duplicada', ordem: 10 }), [400, 409])
  await denied(await api('membros', brasilia, 'POST', { titulo: 'Incompleto', ordem: 1 }), [400])
  const first = await write('membros', brasilia, { titulo: 'Nome repetido', cargo: 'Função', patente: rank.id, ordem: -5 }, true)
  const second = await write('membros', brasilia, { titulo: 'Nome repetido', cargo: 'Função', patente: 2, ordem: -5 }, true)
  const sorted = await json<Page>(await api('membros', brasilia))
  assert.deepEqual(sorted.docs.slice(0, 2).map(doc => doc.id), [first.id, second.id])
  await denied(await api(`membros/${first.id}`, rio), [403, 404])
  const board = await write('diretoria', geral, { reaproveitarMembro: first.id, ordem: 0 }, true)
  await write('diretoria', geral, { nomePublico: 'Outra diretora', cargo: 'Função', ordem: 0 }, true)
  assert.equal(board.cargo, 'Função')
  assert.equal(board.reaproveitadoDe, first.id)
  await write(`patentes/${rank.id}`, geral, { ativo: false })
  await denied(await api(`membros/${second.id}`, brasilia, 'PATCH', { patente: rank.id }), [400, 409])
  await write(`membros/${first.id}`, brasilia, { titulo: 'Nome revisado', ativo: false })
  const still = await persisted('diretoria', board.id)
  assert.equal(still.nomePublico, 'Nome repetido')
  assert.equal(still.patente, rank.id)
  assert.equal(still.ativo, true)
  await write(`patentes/${rank.id}`, geral, { ativo: true })
  await write(`membros/${second.id}`, brasilia, { patente: rank.id })
})

test('representação da mesma unidade preserva histórico e exige resolução antes da transferência', async () => {
  const candidate = await write('membros', brasilia, { titulo: 'Representante de teste', patente: 2, ordem: 0 }, true)
  const assignment = { representantes: [{ membro: candidate.id }, { referenciaHistorica: 'Registro histórico' }] }
  await denied(await api(`regionais/${rj.id}`, geral, 'PATCH', assignment), [400, 409])
  await denied(await api(`regionais/${df.id}`, brasilia, 'PATCH', assignment), [403])
  const one = await write(`regionais/${df.id}`, geral, assignment)
  assert.equal((one.representantes as Doc[])[0].membro, candidate.id)
  await denied(await api(`membros/${candidate.id}`, geral, 'PATCH', { regional: rj.id }), [400, 409])
  await write(`membros/${candidate.id}`, brasilia, { ativo: false })
  assert.equal(((await persisted('regionais', df.id)).representantes as Doc[])[0].membro, candidate.id)
  await write(`regionais/${df.id}`, geral, { representantes: [{ referenciaHistorica: 'Registro histórico' }] })
  await write(`membros/${candidate.id}`, geral, { regional: rj.id })
  await denied(await api(`membros/${candidate.id}`, brasilia), [403, 404])
  assert.equal((await json<Doc>(await api(`membros/${candidate.id}`, rio))).id, candidate.id)
  const race = await write('membros', brasilia, { titulo: 'Representante concorrente', patente: 2, ordem: 0 }, true)
  const results = await Promise.all([
    api(`regionais/${df.id}`, geral, 'PATCH', { representantes: [{ membro: race.id }] }),
    api(`membros/${race.id}`, geral, 'PATCH', { regional: rj.id }),
  ])
  assert.equal(results.filter(response => response.ok).length, 1)
  assert.ok(results.some(response => [400, 409, 503].includes(response.status)))
})

test('Standalone DEV recusa banco com esquema compatível sem a marca e preserva o health check', async () => {
  await stop()
  const database = await fixtureDatabase('DATABASE_MIGRATION_URL')
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-marca-teste-'))
  try {
    const run = await postgres(database, dir)
    const name = database.pathname.slice(1)
    const snapshot = () => query(run, `SELECT json_build_object(
      'contas', (SELECT json_agg(users ORDER BY id) FROM users),
      'sessoes', (SELECT json_agg(users_sessions ORDER BY id) FROM users_sessions),
      'unidades', (SELECT json_agg(regionais ORDER BY id) FROM regionais),
      'auditoria', (SELECT count(*) FROM poc_audit),
      'extensoes', (SELECT json_agg(extname ORDER BY extname) FROM pg_extension),
      'schema', (SELECT json_agg(columns ORDER BY table_name, ordinal_position)
        FROM information_schema.columns WHERE table_schema = 'public')
    )`)
    const before = await snapshot()
    await query(run, `COMMENT ON DATABASE "${name}" IS NULL`)
    try {
      await start()
      await denied(await api('users/login', undefined, 'POST', {
        email: POC_ADMIN_EMAIL, password: POC_ADMIN_PASSWORD,
      }), [500])
      await denied(await api('regionais', geral, 'POST', {
        nome: 'Unidade fictícia que não deve ser gravada', tipo: 'regional', slug: 'recusa-marca',
      }), [500])
      assert.deepEqual(await json(await fetch(base + '/healthz')), { status: 'ok' })
      assert.equal(await snapshot(), before)
    } finally {
      await stop()
      await query(run, `COMMENT ON DATABASE "${name}" IS 'ospapas-poc-disposable'`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})


test('Health check standalone permanece disponível com PostgreSQL inacessível', async () => {
  await stop()
  const unavailable = await assertDisposableDatabase()
  unavailable.port = '1'
  await start(unavailable.href)
  await denied(await api('users/me'), [500])
  assert.deepEqual(await json(await fetch(base + '/healthz')), { status: 'ok' })
})
