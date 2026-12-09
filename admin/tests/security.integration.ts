import { mediaIdentity } from '../src/media/objects.ts'
import { fixtureMediaFile } from './media-fixture.ts'
import { seedLegacyActivities, seedLegacyPeople } from './legacy-people-fixture.ts'
import { connectFixture } from './fixture-db.ts'
import { assertDisposableDatabase } from '../src/experimental.ts'
import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, type PutObjectCommandInput } from '@aws-sdk/client-s3'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'
import config from '../src/payload.config.ts'
import { mediaPool } from '../src/media/model.ts'
import { markUpload } from '../src/media/quotas.ts'
import { closeStorage, storage } from '../src/media/storage.ts'
import { workOnce } from '../src/media/worker.ts'
import { fileKey, hash, jsonBytes } from '../src/publication/contract.ts'
import { stableID } from '../src/publication/projection.ts'
import { ReleaseStore } from '../src/publication/store.ts'
import { publishOnce } from '../src/publication/worker.ts'
import { databaseURL, postgres, query } from '../src/security/recovery-db.ts'
import { backup, restore } from '../src/security/recovery.ts'
import { RecoveryStorage } from '../src/security/recovery-storage.ts'

type Doc = { id: number; updatedAt: string; [key: string]: unknown }
type Job = { id: number; release: string }
type Audit = {
  entidade: string; operacao: string; regional: number | null; operador: number | null; resultado: string
  registro: string; correlacao: string; anterior: Record<string, unknown> | null; novo: Record<string, unknown> | null
}
const store = new ReleaseStore('dev')
const exec = promisify(execFile)
const password = randomBytes(24).toString('hex')
const source = databaseURL(process.env.DATABASE_URL)
const targets = ['POC_RECOVERY_DATABASE_URL', 'POC_RECOVERY_INVALID_TEST_URL'].map(name => databaseURL(process.env[name]))
assert.equal(process.env.POC_PUBLIC_ENV, 'dev')
assert.equal(new Set([source.pathname, ...targets.map(target => target.pathname)]).size, 3)
let payload: Payload
let server: ChildProcess
let demo: ChildProcess
let adminBase: string
let publicBase: string
let general: string
let regional: string
let other: string
let author: Doc
let unit: Doc
let otherUnit: Doc
let member: Doc
let director: Doc
let legacyPeople: Awaited<ReturnType<typeof seedLegacyPeople>>
let event: Doc
let cover: { id: number; uuid: string }
let agenda: Doc
let recovery: Awaited<ReturnType<typeof backup>>
let archivedRelease: string
let capturedIncident: string
let lateIncident: string
let quotaBackup: object
let reservedForBackup: number
let preservedMedia: object
let unresolvedForBackup: { id: number; tentativa: string }

async function readyAsset(tipo: 'imagem' | 'video', bytes: Buffer, operator = regional) {
  const asset = await json<{ id: number; uuid: string }>(api('midias/reserva', operator, 'POST', {
    arquivo: tipo === 'imagem' ? 'fixture.png' : 'fixture.mp4', tipo, tamanho: bytes.length,
  }), 201)
  await expect(await api(`midias/${asset.uuid}/envio`, operator, 'PUT', bytes), 202)
  await workOnce(payload)
  await expect(await api(`midias/${asset.uuid}/publicar`, operator, 'POST',
    tipo === 'imagem' ? { alt: 'Imagem azul fictícia' } : {}), 200)
  return asset
}

async function launch(args: string[], variables: Record<string, string | undefined>) {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address === 'object')
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  const base = `http://127.0.0.1:${address.port}`
  const child = spawn(process.execPath, args, {
    env: { ...process.env, PORT: String(address.port), POC_PUBLIC_PORT: String(address.port), HOSTNAME: '127.0.0.1',
      NODE_ENV: 'production', ...variables },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let errorLog = ''
  child.stderr!.on('data', chunk => { errorLog = (errorLog + String(chunk)).slice(-6000) })
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) break
    if ((await fetch(base + '/healthz').catch(() => undefined))?.ok) return { base, child }
    await delay(50)
  }
  child.kill()
  throw new Error(`Standalone indisponível: ${errorLog}`)
}

async function stop(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill()
  await exited
}

function api(path: string, token?: string, method = 'GET', body?: object | Buffer, metadata?: Record<string, string>) {
  const headers = new Headers(metadata)
  if (token) headers.set('Authorization', `JWT ${token}`)
  if (body) headers.set('Content-Type', Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json')
  return fetch(`${adminBase}/api/${path}`, {
    method, headers, body: Buffer.isBuffer(body) ? new Uint8Array(body) : body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
}

async function expect(response: Response, status: number) {
  if (response.status !== status) assert.fail(`${new URL(response.url).pathname}: ${response.status}, esperado ${status}. ${await response.text()}`)
  return response
}

async function json<T>(pending: Promise<Response>, status: number) {
  return (await expect(await pending, status)).json() as Promise<T>
}

async function write(path: string, token: string, data: object, method = 'POST') {
  return (await json<{ doc: Doc }>(api(path, token, method, data), method === 'POST' ? 201 : 200)).doc
}

async function login(email: string, secret = password) {
  return (await json<{ token: string }>(api('users/login', undefined, 'POST', { email, password: secret }), 200)).token
}

function submit(token: string, acao: 'publicar' | 'revogar' | 'revogar_midia', fields: object) {
  return json<Job>(api('publicacoes/solicitar', token, 'POST', { acao, ambiente: 'dev', ...fields },
    { 'Idempotency-Key': randomUUID() }), 202)
}

const selection = (colecao: string, { id }: Doc) => ({ colecao, id })
const publishUnit = (token = regional) => submit(token, 'publicar', { registros: [selection('sedes', unit)] })

async function run(status = 'publicado') {
  const result = await publishOnce(payload)
  assert.equal(result?.status, status, JSON.stringify(result))
  return result
}

async function state(job: Job) {
  return (await mediaPool(payload).query('SELECT estado, erro, etag_em_ativacao FROM publicacoes WHERE id = $1', [job.id])).rows[0]
}

const expire = (job: Job) =>
  mediaPool(payload).query("UPDATE publicacoes SET expira = now() - interval '1 second' WHERE id = $1", [job.id])

async function interruptPublisher() {
  const result = await mediaPool(payload).query<{ killed: boolean }>(`
    SELECT pg_terminate_backend(pid, 5000) AS killed FROM pg_locks
    WHERE locktype = 'advisory' AND classid = 502020 AND objid = 0 AND granted
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
  `)
  assert.deepEqual(result.rows, [{ killed: true }])
}

async function publicManifest() {
  return (await expect(await fetch(publicBase + '/manifest.json'), 200)).json()
}

before(async () => {
  await assertDisposableDatabase()
  for (const target of targets) await assertDisposableDatabase(target.href)
  payload = await getPayload({ config })
  assert.equal((await payload.count({ collection: 'publicacoes', overrideAccess: true })).totalDocs, 0)
  const apiServer = await launch(['.next/standalone/server.js'], { POC_ADMIN_EMAIL: undefined, POC_ADMIN_PASSWORD: undefined })
  adminBase = apiServer.base
  server = apiServer.child
  const publicServer = await launch(['scripts/publication-demo.ts'], {
    DATABASE_URL: 'postgresql://127.0.0.1:1/banco-indisponivel', PAYLOAD_SECRET: undefined,
  })
  publicBase = publicServer.base
  demo = publicServer.child
  general = await login(process.env.POC_ADMIN_EMAIL!, process.env.POC_ADMIN_PASSWORD!)
  unit = await write('regionais', general, { nome: 'Sede fictícia Gama', slug: 'gama-ficticia', tipo: 'regional' })
  otherUnit = await write('regionais', general, { nome: 'Sede fictícia Beta', slug: 'beta-ficticia', tipo: 'regional' })
  author = await write('users', general, { nome: 'Operador fictício', email: 'regional-gama@example.invalid', perfil: 'regional', regional: unit.id, password })
  await write('users', general, { nome: 'Operador fictício', email: 'regional-beta@example.invalid', perfil: 'regional', regional: otherUnit.id, password })
  regional = await login(String(author.email))
  other = await login('regional-beta@example.invalid')
  member = await write('membros', regional, { patente: 2, ordem: 0, titulo: 'Nome pessoal fictício da auditoria' })
  director = await write('diretoria', general, {
    nomePublico: 'Nome nacional inicial', cargo: 'Diretora fictícia', ordem: 2, altNoUso: 'Retrato nacional anterior',
  })
  agenda = await write('agenda', regional, { titulo: 'Agenda segura', _status: 'published', categoria: 1,
    organizador: 'Organizador fictício', situacao: 'confirmado', periodo: { inicio: { ano: 2026 } },
  })
  await write(`agenda/${agenda.id}?draft=true`, regional, { titulo: 'Revisão de agenda privada', _status: 'draft' }, 'PATCH')
  const bytes = await sharp({ create: { width: 40, height: 60, channels: 3, background: 'blue' } }).png().toBuffer()
  cover = await readyAsset('imagem', bytes)
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-rec-video-'))
  try {
    const file = join(dir, 'sintetico.mp4')
    await exec('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=12',
      '-t', '1', '-threads', '2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', file])
    const footage = await readyAsset('video', await readFile(file))
    event = await write('eventos', regional, {
      titulo: 'Evento fictício de recuperação', capaMidia: cover.id, videoMidia: footage.id,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  const otherCover = await readyAsset('imagem', await sharp({
    create: { width: 40, height: 60, channels: 3, background: 'green' },
  }).png().toBuffer(), other)
  await write(`regionais/${unit.id}`, regional, { sobre: 'Descrição fictícia de Gama', capaMidia: cover.id }, 'PATCH')
  await write(`regionais/${otherUnit.id}`, other, { sobre: 'Descrição fictícia de Beta', capaMidia: otherCover.id }, 'PATCH')
  await submit(general, 'publicar', { registros: [selection('sedes', unit), selection('sedes', otherUnit)] })
  await run()
  await publishUnit()
  await run()
  const get = async (id: number) => {
    const { rows: [row] } = await mediaPool(payload).query<{ otimizado: string }>('SELECT otimizado FROM midias WHERE id = $1', [id])
    return Buffer.from(await (await fixtureMediaFile(mediaPool(payload), row.otimizado)).Body!.transformToByteArray())
  }
  await seedLegacyActivities(payload, store, {
    agenda: agenda.id, event: event.id, unit: unit.id, cover: await get(cover.id), video: await get(Number(event.videoMidia)),
  })
  legacyPeople = await seedLegacyPeople(payload, store, { member: member.id, unit: unit.id, directors: [director.id] })
})

after(async () => {
  await Promise.all([stop(server), stop(demo)])
  closeStorage()
  await payload?.destroy()
})

test('Auditoria registra autoria, aprovação e publicação com leitura restrita e sem dados privados', async () => {
  await expect(await api('auditoria'), 403)
  const forGeneral = (await json<{ eventos: Audit[] }>(api('auditoria', general), 200)).eventos
  assert.ok(forGeneral.some(log => log.entidade === 'users' && log.operacao === 'insert'))
  assert.ok(forGeneral.some(log => log.resultado === 'recusado'))
  const forRegional = (await json<{ eventos: Audit[] }>(api('auditoria', regional), 200)).eventos
  assert.ok(forRegional.length > 0 && forRegional.every(log => log.regional === unit.id))
  assert.ok(forRegional.some(log => log.entidade === 'midias' && log.operacao === 'aprovar' && log.operador === author.id))
  assert.ok(forRegional.some(log => log.entidade === 'publicacoes' && log.operacao === 'resultado'))
  const forOther = (await json<{ eventos: Audit[] }>(api('auditoria', other), 200)).eventos
  assert.ok(forOther.every(log => log.regional === otherUnit.id))
  const exported = JSON.stringify(forGeneral)
  assert.doesNotMatch(exported, /example\.invalid|Imagem azul|senha|password|token|digest|otimizado/i)
  assert.ok([404, 405].includes((await api('auditoria', general, 'DELETE')).status))
  const rewrite = 'UPDATE poc_audit SET operacao = operacao'
  await assert.rejects(mediaPool(payload).query(rewrite), { code: '42501' })
  const owner = await connectFixture(payload, 'DATABASE_MIGRATION_URL')
  try {
    await assert.rejects(owner.query(rewrite), /somente para acréscimo/)
  } finally {
    await owner.end()
  }
})

test('auditoria de pessoas registra alterações isoladas de nome e alt no escopo correto', async () => {
  const memberPath = `membros/${member.id}`
  const directorPath = `diretoria/${director.id}`
  await write(memberPath, regional, { altNoUso: 'Retrato regional anterior' }, 'PATCH')
  await write(memberPath, regional, { titulo: 'Nome regional revisado' }, 'PATCH')
  await write(memberPath, regional, { altNoUso: 'Retrato regional revisado' }, 'PATCH')
  await write(directorPath, general, { nomePublico: 'Nome nacional revisado' }, 'PATCH')
  await write(directorPath, general, { altNoUso: 'Retrato nacional revisado' }, 'PATCH')

  const operator = (await json<{ user: Doc }>(api('users/me', general), 200)).user.id
  const regionalAudit = (await json<{ eventos: Audit[] }>(api('auditoria', regional), 200)).eventos
  const generalAudit = (await json<{ eventos: Audit[] }>(api('auditoria', general), 200)).eventos
  const assertChange = (entries: Audit[], entity: string, id: number, field: string, before: string, after: string,
    authorId: number, scope: number | null) => {
    const update = entries.find(row => row.entidade === entity && row.registro === String(id) &&
      row.operacao === 'update' && row.anterior?.[field] === before && row.novo?.[field] === after)
    assert.ok(update, `Auditoria de ${entity}.${field}`)
    assert.equal(update.operador, authorId)
    assert.equal(update.regional, scope)
    assert.equal(update.resultado, 'sucesso')
    assert.match(update.correlacao, /^[\da-f-]{36}$/)
    assert.deepEqual(Object.keys(update.novo!).filter(key => update.novo![key] !== update.anterior![key]), [field])
    return update.correlacao
  }
  const ids = [
    assertChange(regionalAudit, 'membros', member.id, 'titulo', 'Nome pessoal fictício da auditoria', 'Nome regional revisado', author.id, unit.id),
    assertChange(regionalAudit, 'membros', member.id, 'alt_no_uso', 'Retrato regional anterior', 'Retrato regional revisado', author.id, unit.id),
    assertChange(generalAudit, 'diretoria', director.id, 'nome_publico', 'Nome nacional inicial', 'Nome nacional revisado', operator, null),
    assertChange(generalAudit, 'diretoria', director.id, 'alt_no_uso', 'Retrato nacional anterior', 'Retrato nacional revisado', operator, null),
  ]
  assert.equal(new Set(ids).size, 4)
  assert.ok(regionalAudit.every(row => row.entidade !== 'diretoria'))
  const archivedBoard = await (await expect(await fetch(publicBase + '/' + fileKey(legacyPeople.release, 'diretoria')), 200)).json()
  assert.equal(archivedBoard.dados[0].nome, 'Diretoria legada 1')
  assert.equal(archivedBoard.dados[0].capa.arquivo, legacyPeople.asset)
})

test('Conta Regional de unidade desativada perde login, acesso de conteúdo e publicação pendente', async () => {
  const previous = await store.pointer()
  const pending = await publishUnit()
  const png = await sharp({ create: { width: 24, height: 24, channels: 3, background: 'yellow' } }).png().toBuffer()
  const reserved = await json<{ id: number; uuid: string }>(api('midias/reserva', regional, 'POST', {
    arquivo: 'suspenso.png', tipo: 'imagem', tamanho: png.length,
  }), 201)
  await expect(await api(`midias/${reserved.uuid}/envio`, regional, 'PUT', png), 202)
  const phase = async () => (await mediaPool(payload).query('SELECT fase FROM midias WHERE id = $1', [reserved.id])).rows[0]?.fase
  await write(`regionais/${unit.id}`, general, { ativo: false }, 'PATCH')
  await workOnce(payload)
  assert.equal(await phase(), 'pendente')
  await expect(await api('users/login', undefined, 'POST', { email: author.email, password }), 403)
  await expect(await api(`membros/${member.id}`, regional), 403)
  await expect(await api('eventos', regional, 'POST', { titulo: 'Alteração vedada' }), 403)
  await expect(await api(`midias/${cover.uuid}/arquivo/otimizado`, regional), 403)
  await run('falhou')
  assert.equal((await state(pending)).erro, 'autorizacao_revogada')
  const current = await store.pointer()
  assert.deepEqual(current?.value.ativa, previous?.value.ativa)
  assert.deepEqual(current?.value.revogados, previous?.value.revogados)
  assert.equal(current?.value.bloqueio, undefined)
  assert.notEqual(current?.etag, previous?.etag)
  assert.equal((await json<Doc>(api(`membros/${member.id}`, general), 200)).id, member.id)
  await write(`regionais/${unit.id}`, general, { ativo: true }, 'PATCH')
  await workOnce(payload)
  assert.equal(await phase(), 'pronta')
})

test('Mudanças de perfil e lotação invalidam credenciais emitidas anteriormente', async () => {
  const account = await json<{ user: Doc }>(api('users/me', other), 200)
  const url = `users/${account.user.id}`
  await write(url, general, { perfil: 'geral', regional: null }, 'PATCH')
  await expect(await api('auditoria', other), 403)
  const promoted = await login('regional-beta@example.invalid')
  await write(url, general, { perfil: 'regional', regional: unit.id }, 'PATCH')
  await expect(await api('auditoria', promoted), 403)
  const assigned = await login('regional-beta@example.invalid')
  await write(url, general, { regional: otherUnit.id }, 'PATCH')
  await expect(await api('auditoria', assigned), 403)
  other = await login('regional-beta@example.invalid')
})

test('Transferências concorrentes e edição com revisão antiga devolvem conflito sem auditoria de sucesso indevida', async () => {
  const candidate = await write('membros', regional, { patente: 2, ordem: 0, titulo: 'Transferência concorrente fictícia' })
  const path = `membros/${candidate.id}`
  const prior = await json<Doc>(api(path, general), 200)
  const revision = { 'If-Match': JSON.stringify(prior.updatedAt) }
  const third = await write('regionais', general, { nome: 'Sede fictícia Delta', slug: 'delta-ficticia', tipo: 'regional' })
  const responses = await Promise.all([otherUnit.id, third.id].map(regional => api(path, general, 'PATCH', { regional }, revision)))
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409])
  const latest = await json<Doc>(api(path, general), 200)
  await expect(await api(path, general, 'PATCH', { titulo: 'Sobrescrita evitada' }, revision), 409)
  await expect(await api(path, general, 'PATCH', { titulo: 'Edição autorizada com revisão' },
    { 'If-Match': JSON.stringify(latest.updatedAt) }), 200)
  const { rows } = await mediaPool(payload).query(
    "SELECT * FROM poc_audit WHERE entidade = 'membros' AND registro = $1 AND anterior->'regional_id' <> novo->'regional_id'",
    [candidate.id],
  )
  assert.equal(rows.length, 1)
  assert.equal(rows[0].regional, null)
})

test('Revogação de aprovação de mídia entre preparo e ativação mantém a release anterior', async () => {
  const previous = await store.pointer()
  const job = await publishUnit()
  const outcome = await publishOnce(payload, 'dev', {
    beforeActivate: async () => {
      await expect(await api(`midias/${cover.uuid}/retirar-aprovacao`, regional, 'POST'), 403)
      await expect(await api(`midias/${cover.uuid}/retirar-aprovacao`, general, 'POST'), 200)
    },
  })
  assert.equal(outcome?.status, 'falhou')
  assert.equal((await state(job)).erro, 'midia_invalida')
  const current = await store.pointer()
  assert.deepEqual(current?.value.ativa, previous?.value.ativa)
  assert.deepEqual(current?.value.revogados, previous?.value.revogados)
  assert.equal(current?.value.bloqueio, undefined)
  assert.notEqual(current?.etag, previous?.etag)
  const logs = (await json<{ eventos: Audit[] }>(api('auditoria', general), 200)).eventos
  assert.ok(logs.some(log => log.entidade === 'midias' && log.operacao === 'revogar' && log.operador))
  await expect(await api(`midias/${cover.uuid}/publicar`, regional, 'POST', { alt: 'Imagem azul revalidada' }), 200)
})

test('Perda da conexão antes da escrita preserva o manifesto e permite retomar com autorização vigente', async () => {
  const previous = await store.pointer()
  const job = await publishUnit()
  const interrupted = await publishOnce(payload, 'dev', { beforeActivate: interruptPublisher })
  assert.equal(interrupted?.status, 'processando')
  assert.deepEqual(await store.pointer(), previous)
  assert.equal((await state(job)).etag_em_ativacao, null)
  await expire(job)
  await run()
  assert.equal((await store.pointer())?.value.ativa.id, job.release)
})

test('Resposta perdida após escrita no Moto é reconciliada sem regravar o manifesto', async () => {
  const job = await publishUnit()
  const apiClient = storage().client
  const name = 'perdaRespostaManifesto'
  apiClient.middlewareStack.add((next, context) => async args => {
    const input = args.input as PutObjectCommandInput
    const result = await next(args)
    if (context.commandName === 'PutObjectCommand' && input.Bucket === store.buckets.releases && input.Key === 'manifest.json') {
      throw new Error('Resposta perdida no transporte de teste.')
    }
    return result
  }, { step: 'initialize', name })
  try {
    await run('processando')
  } finally {
    apiClient.middlewareStack.remove(name)
  }
  const afterWrite = await store.pointer()
  assert.equal(afterWrite?.value.ativa.id, job.release)
  assert.ok((await state(job)).etag_em_ativacao)
  await expire(job)
  await run('reconciliado')
  assert.deepEqual(await store.pointer(), afterWrite)
})

test('Após perder a conexão durante a ativação, a barreira invalida a escrita atrasada antes de confirmar revogação', async () => {
  const previous = await store.pointer()
  const job = await publishUnit()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const apiClient = storage().client
  const name = 'armazenamentoAtrasado'
  let held = false
  apiClient.middlewareStack.add((next, context) => async args => {
    const input = args.input as PutObjectCommandInput
    if (!held && context.commandName === 'PutObjectCommand' && input.Bucket === store.buckets.releases && input.Key === 'manifest.json') {
      held = true
      entered.resolve()
      await release.promise
    }
    return next(args)
  }, { step: 'initialize', name })
  const oldWorker = publishOnce(payload)
  const target = 'b'.repeat(64)
  try {
    assert.equal(await Promise.race([entered.promise.then(() => 'entrou'), oldWorker, delay(10_000, 'timeout', { ref: false })]), 'entrou')
    assert.equal((await state(job)).etag_em_ativacao, previous?.etag)
    await interruptPublisher()
    await write(`users/${author.id}`, general, { ativo: false }, 'PATCH')
    const revocation = await submit(general, 'revogar', { alvo: target })
    assert.equal(await publishOnce(payload), undefined)
    await expire(job)
    await run('falhou')
    const fenced = await store.pointer()
    assert.deepEqual(fenced?.value.ativa, previous?.value.ativa)
    assert.notEqual(fenced?.etag, previous?.etag)
    assert.equal((await state(job)).erro, 'autorizacao_revogada')
    await run()
    const latest = await store.pointer()
    assert.equal(latest?.value.ativa.id, revocation.release)
    assert.ok(latest?.value.revogados.includes(target))
    release.resolve()
    assert.equal((await oldWorker)?.status, 'processando')
    assert.deepEqual(await store.pointer(), latest)
  } finally {
    release.resolve()
    await oldWorker
    apiClient.middlewareStack.remove(name)
  }
  await write(`users/${author.id}`, general, { ativo: true }, 'PATCH')
  regional = await login(String(author.email))
})

async function captureBackup() {
  process.env.POC_RECOVERY_MAINTENANCE = '1'
  try {
    return await backup(payload)
  } finally {
    delete process.env.POC_RECOVERY_MAINTENANCE
  }
}

const mediaRecoveryState = (eventID: number) => `SELECT json_build_object(
  'galeria', (SELECT json_agg(json_build_object('id',g.id,'ordem',g._order,'midia',g.midia_id,
    'poster',g.poster_id,'alt',g.alt_no_uso,'uso',u.id,'autorizacao',a.autorizacao,'estado',a.estado) ORDER BY g._order)
    FROM eventos_galeria g JOIN midias_uso_atual u ON u.entidade='eventos' AND u.registro=g._parent_id AND u.item=g.id
    CROSS JOIN LATERAL public.poc_estado_uso_midia(u.id,'site_institucional') a WHERE g._parent_id=${eventID}),
  'reaproveitamentos', (SELECT json_agg(json_build_object('nacional',r.nacional_id,'regional',r.regional_id,
    'versao_nacional',r.versao_nacional,'versao_regional',r.versao_regional,'arquivada',a.arquivada,
    'original_compartilhado',n.objeto_id=o.objeto_id) ORDER BY r.nacional_id)
    FROM midias_reaproveitamentos r JOIN midias nmid ON nmid.id=r.nacional_id JOIN midias omid ON omid.id=r.regional_id
    JOIN midias_objetos_vinculos n ON n.chave_logica=nmid.origem
    JOIN midias_objetos_vinculos o ON o.chave_logica=omid.origem
    JOIN midias_arquivamentos a ON a.midia_id=r.nacional_id)
)`

test('Backup real guarda banco comprimido, registros e objetos referenciados com autenticação criptográfica', async () => {
  await publishUnit()
  archivedRelease = (await publicManifest()).ativa.id
  await write(`membros/${member.id}`, regional, { fotoMidia: cover.id }, 'PATCH')
  const national = await json<{ id: number }>(api(`midias/${cover.uuid}/reaproveitar-diretoria`, general, 'POST',
    { membro: member.id, alt: 'Retrato nacional do ensaio de backup' }), 201)
  const pool = mediaPool(payload)
  const { rows: [origin] } = await pool.query<{ otimizado: string }>('SELECT otimizado FROM midias WHERE id=$1', [cover.id])
  const { rows: [copy] } = await pool.query<{ uuid: string }>('SELECT uuid FROM midias WHERE id=$1', [national.id])
  await write(`diretoria/${director.id}`, general, { capaMidia: national.id }, 'PATCH')
  await expect(await api(`midias/${copy.uuid}/arquivar`, general, 'POST'), 200)
  const eventPath = `eventos/${event.id}`
  const current = await json<Doc>(api(eventPath, regional), 200)
  await expect(await api(eventPath, regional, 'PATCH', { galeria: [
    { midia: Number(event.videoMidia), poster: cover.id }, { midia: cover.id, altNoUso: 'Foto azul na galeria' },
  ] }, { 'If-Match': JSON.stringify(current.revisaoGaleria) }), 200)
  const { rows: gallery } = await pool.query<{ id: string; midia_id: number; uuid: string }>(`
    SELECT u.id,u.midia_id,m.uuid FROM midias_uso_atual u JOIN midias m ON m.id=u.midia_id
    JOIN eventos_galeria g ON g.id=u.item AND g._parent_id=u.registro
    WHERE u.entidade='eventos' AND u.registro=$1 ORDER BY g._order
  `, [event.id])
  assert.deepEqual(gallery.map(use => use.midia_id), [Number(event.videoMidia), cover.id])
  for (const use of gallery) {
    await expect(await api(`midias/${use.uuid}/utilizacoes/${use.id}/autorizar`, regional, 'POST', { finalidade: 'site_institucional' }), 201)
  }
  const { rows: [mediaState] } = await pool.query<{ json_build_object: {
    galeria: { autorizacao: string; estado: string }[]; reaproveitamentos: { arquivada: boolean; original_compartilhado: boolean }[]
  } }>(mediaRecoveryState(event.id))
  assert.equal(mediaState.json_build_object.galeria.length, 2)
  assert.ok(mediaState.json_build_object.galeria.every(use => use.autorizacao && use.estado === 'vigente'))
  assert.equal(mediaState.json_build_object.reaproveitamentos.length, 1)
  assert.ok(mediaState.json_build_object.reaproveitamentos[0].arquivada && mediaState.json_build_object.reaproveitamentos[0].original_compartilhado)
  preservedMedia = mediaState.json_build_object
  const pinned = await mediaIdentity(pool, origin.otimizado)
  assert.ok(pinned)
  const independent = await readyAsset('imagem', await sharp({
    create: { width: 57, height: 43, channels: 3, background: 'coral' },
  }).png().toBuffer())
  const { rows: [independentRow] } = await pool.query<{ otimizado: string; miniatura: string }>(
    'SELECT otimizado,miniatura FROM midias WHERE id=$1', [independent.id])
  const privateStore = storage()
  const thumbnail = await mediaIdentity(pool, independentRow.miniatura)
  assert.ok(thumbnail)
  capturedIncident = thumbnail.id
  const thumbnailMarker = await privateStore.client.send(new DeleteObjectCommand({ Bucket: privateStore.bucket, Key: thumbnail.chave }))
  assert.ok(thumbnailMarker.VersionId)
  try {
    await expect(await api(`midias/${independent.uuid}/arquivo/miniatura`, regional), 404)
    assert.equal((await mediaIdentity(pool, independentRow.miniatura)).incidente, true)
  } finally {
    await privateStore.client.send(new DeleteObjectCommand({
      Bucket: privateStore.bucket, Key: thumbnail.chave, VersionId: thumbnailMarker.VersionId,
    }))
  }
  const { cotas } = await json<{ cotas: { revisao: string } }>(api('configuracoes', general), 200)
  const { rows: allocated } = await pool.query<{ regional: number | null; bytes: number }>(`
    SELECT regional_id AS regional,sum(tamanho)::integer AS bytes FROM midias_cota_exp WHERE reservada OR utilizada GROUP BY regional_id
  `)
  const nationalBytes = (allocated.find(row => row.regional === null)?.bytes ?? 0) + 4096
  const units = allocated.flatMap(row => row.regional == null ? [] : [{ unidade: row.regional, bytes: row.bytes + 4096 }])
  quotaBackup = await json<object>(api('configuracoes/cotas', general, 'PUT', {
    global: 1024 * 1024, nacional: nationalBytes, unidades: units,
  }, { 'If-Match': JSON.stringify(cotas.revisao) }), 200)
  const reserve = await json<{ id: number }>(api('midias/reserva', general, 'POST', {
    arquivo: 'reserva-backup.png', tipo: 'imagem', tamanho: 256,
  }), 201)
  reservedForBackup = reserve.id
  const unresolved = await json<{ id: number }>(api('midias/reserva', general, 'POST', {
    arquivo: 'envio-inconclusivo.png', tipo: 'imagem', tamanho: 128,
  }), 201)
  unresolvedForBackup = { id: unresolved.id, tentativa: randomUUID() }
  const marker = await privateStore.client.send(new DeleteObjectCommand({ Bucket: privateStore.bucket, Key: pinned.chave }))
  assert.ok(marker.VersionId)
  const writer = await pool.connect()
  let capture: ReturnType<typeof captureBackup> | undefined
  try {
    await writer.query('BEGIN')
    const { rows: [{ pid }] } = await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    const { rows: [asset] } = await writer.query<{ operador: number }>(
      "UPDATE midias SET fase='recebendo' WHERE id=$1 RETURNING operador", [unresolved.id])
    assert.equal(await markUpload(writer, asset.operador, unresolved.id, unresolvedForBackup.tentativa, 'iniciar'), true)
    await writer.query("UPDATE midias SET fase='falhou',expira=clock_timestamp() WHERE id=$1", [unresolved.id])
    capture = captureBackup()
    void capture.catch(() => undefined)
    const deadline = performance.now() + 5000
    let waiting = false
    do {
      const { rows: [barrier] } = await pool.query<{ waiting: boolean }>(`SELECT EXISTS (
        SELECT FROM pg_locks WHERE locktype='advisory' AND classid=0 AND objid=502011
          AND NOT granted AND $1::integer=ANY(pg_blocking_pids(pid))
      ) AS waiting`, [pid])
      waiting = barrier.waiting
      if (!waiting) await delay(25)
    } while (!waiting && performance.now() < deadline)
    assert.equal(waiting, true, 'O backup deve aguardar o compromisso de capacidade.')
    await writer.query('COMMIT')
    recovery = await capture
  } finally {
    await writer.query('ROLLBACK')
    writer.release()
    await capture?.catch(() => undefined)
    await privateStore.client.send(new DeleteObjectCommand({ Bucket: privateStore.bucket, Key: pinned.chave, VersionId: marker.VersionId }))
  }
  assert.ok(recovery.dumpBytes > 0 && recovery.objects >= 16)
  const late = await mediaIdentity(pool, independentRow.otimizado)
  assert.ok(late)
  lateIncident = late.id
  const lateMarker = await privateStore.client.send(new DeleteObjectCommand({ Bucket: privateStore.bucket, Key: late.chave }))
  assert.ok(lateMarker.VersionId)
  await expect(await api(`midias/${independent.uuid}/arquivo/otimizado`, regional), 404)
  assert.equal((await mediaIdentity(pool, independentRow.otimizado)).incidente, true)
  const recoveryStore = new RecoveryStorage('dev')
  const dumpDir = await mkdtemp(join(tmpdir(), 'ospapas-backup-incidentes-'))
  try {
    const ciphertext = await recoveryStore.client.send(new GetObjectCommand({
      Bucket: recoveryStore.bucket, Key: `sets/${recovery.id}/database`,
    }))
    const bytes = Buffer.from(await ciphertext.Body!.transformToByteArray())
    assert.notEqual(bytes.subarray(0, 5).toString(), 'PGDMP')
    const dump = await recoveryStore.get(`sets/${recovery.id}/database`)
    assert.equal(dump.subarray(0, 5).toString(), 'PGDMP')
    const dumpPath = join(dumpDir, 'snapshot.dump')
    await writeFile(dumpPath, dump, { mode: 0o600 })
    const pg = await postgres(source, dumpDir)
    const incidents = await pg('pg_restore', ['-a', '-n', 'public', '-t', 'midias_objetos_incidentes', '-f', '-', dumpPath])
    assert.ok(incidents.includes(capturedIncident))
    assert.ok(!incidents.includes(lateIncident))
    const catalog = JSON.parse((await recoveryStore.get(`sets/${recovery.id}/catalog`)).toString())
    const entries = catalog.objects.filter((item: { physical?: { id: string } }) => item.physical?.id === pinned.id)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].version, pinned.versao_fisica)
    assert.equal(entries[0].sha256, pinned.sha256)
    assert.ok((await pool.query('SELECT nacional_id FROM midias_reaproveitamentos WHERE nacional_id=$1', [national.id])).rowCount)
    const history = JSON.parse((await recoveryStore.get(`sets/${recovery.id}/autorizacoes-midias`)).toString())
    assert.ok(history.autorizacoes.length >= 2)
    assert.equal((await mediaPool(payload).query('SELECT * FROM midias_autorizacoes')).rows.length, 0)
  } finally {
    recoveryStore.close()
    await rm(dumpDir, { recursive: true, force: true })
  }
  console.info('MEDICAO_BACKUP', JSON.stringify({ ...recovery, id: undefined }))
})

test('Um segundo conjunto reutiliza blobs de mídia e guarda seu próprio catálogo e arquivo de banco', async () => {
  const vault = new RecoveryStorage('dev')
  try {
    const blobs = () => vault.client.send(new ListObjectsV2Command({ Bucket: vault.bucket, Prefix: 'blobs/' }))
    const initial = await blobs()
    const next = await captureBackup()
    assert.notEqual(next.id, recovery.id)
    assert.equal(next.objects, recovery.objects)
    assert.deepEqual((await blobs()).Contents, initial.Contents)
    assert.ok(await vault.get(`sets/${next.id}/catalog`))
    assert.ok(await vault.get(`sets/${recovery.id}/catalog`))
  } finally {
    vault.close()
  }
})

test('Destinos cruzados, catálogo incompatível, mídia ausente e arquivo corrompido são recusados antes da restauração', async () => {
  await assert.rejects(restore(payload, recovery.id, targets[1].href, 'hml', 'outro'), /mesmo ambiente/)
  await assert.rejects(restore(payload, recovery.id, source.href, 'dev', 'origem'), /diferente da origem/)
  const samePrincipal = new URL(source)
  samePrincipal.pathname = targets[1].pathname
  await assert.rejects(restore(payload, recovery.id, samePrincipal.href, 'dev', 'isolado'), /identidade PostgreSQL separada/)
  const vault = new RecoveryStorage('dev')
  try {
    const originalCatalog = JSON.parse((await vault.get(`sets/${recovery.id}/catalog`)).toString())
    const id = randomUUID()
    await vault.put(`sets/${id}/catalog`, jsonBytes({ ...originalCatalog, id, schema: 'incompativel' }))
    await assert.rejects(restore(payload, id, targets[1].href, 'dev', 'invalido'), /incompleto ou incompatível/)
    const asset = originalCatalog.objects.find((item: { area: string }) => item.area === 'privado')
    assert.ok(asset)
    const key = `blobs/${asset.sha256}`
    const object = await vault.client.send(new GetObjectCommand({ Bucket: vault.bucket, Key: key }))
    const bytes = await object.Body!.transformToByteArray()
    await vault.client.send(new DeleteObjectCommand({ Bucket: vault.bucket, Key: key }))
    try {
      await assert.rejects(restore(payload, recovery.id, targets[1].href, 'dev', 'invalido'), { name: 'NoSuchKey' })
      await vault.putObject(vault.bucket, key, Buffer.alloc(bytes.length, 37), 'application/octet-stream')
      await assert.rejects(restore(payload, recovery.id, targets[1].href, 'dev', 'invalido'), /integridade/)
    } finally {
      await vault.client.send(new DeleteObjectCommand({ Bucket: vault.bucket, Key: key }))
      await vault.putObject(vault.bucket, key, Buffer.from(bytes), 'application/octet-stream')
    }
    const dir = await mkdtemp(join(tmpdir(), 'ospapas-rec-check-'))
    try {
      assert.equal(await query(await postgres(targets[1], dir), "SELECT to_regclass('public.users') IS NULL"), 't')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  } finally {
    vault.close()
  }
})

test('Restauração real preserva rascunhos, trilha e objetos, bloqueia sessões e fila e deixa revogação posterior ativa', async () => {
  const publicId = stableID('eventos', event.id)
  const eventRelease = await (await expect(await fetch(publicBase + '/releases/' + archivedRelease + '/eventos.json'), 200)).json()
  const assetKey: string = eventRelease.dados[0].capa.arquivo
  await submit(general, 'revogar', { alvo: publicId })
  await submit(general, 'revogar', { alvo: assetKey })
  await submit(general, 'revogar', { alvo: legacyPeople.asset })
  const { rows: [use] } = await mediaPool(payload).query(`
    SELECT u.id,u.midia_uuid FROM midias_uso_atual u
    WHERE u.entidade='eventos' AND u.registro=$1 AND u.contexto='capa'
  `, [event.id])
  assert.ok(use)
  const originalAuthor = await write('users', general, {
    nome: 'Geral responsável pela revogação', email: 'autor-revogacao@example.invalid', perfil: 'geral', password,
  })
  const revocation = await submit(await login(String(originalAuthor.email)), 'revogar_midia', {
    alcance: 'utilizacao', midia: use.midia_uuid, uso: use.id, motivo: 'Bloqueio posterior ao backup de teste',
    evidencia: 'referencia_restrita_recuperacao',
  })
  // O pedido pendente precede a revogação local. A cópia restaurada deve mantê-lo em quarentena.
  const beforeRefusal = await publicManifest()
  const rejected = await run('falhou')
  assert.equal(rejected && 'reason' in rejected && rejected.reason, 'origem_revogacao_inconclusiva')
  assert.deepEqual(await publicManifest(), beforeRefusal)
  await run()
  await run()
  await run()
  await write(`users/${originalAuthor.id}`, general, { ativo: false }, 'PATCH')
  await run('falhou')
  const resumed = await json<Job>(api(`publicacoes/${revocation.id}/repetir`, general, 'POST'), 202)
  const { rows: [auditResume] } = await mediaPool(payload).query('SELECT responsavel,correlacao FROM midias_retomadas WHERE execucao=$1',
    [resumed.id])
  await run()
  await write(`users/${author.id}`, general, { ativo: false }, 'PATCH')
  const active = await publicManifest()
  assert.equal(active.ativa.id, resumed.release)
  assert.ok(active.revogados.includes(publicId))
  assert.ok(active.revogados.includes(assetKey))
  assert.ok(active.revogados.includes(legacyPeople.asset))
  await expect(await fetch(publicBase + '/' + legacyPeople.asset), 404)
  assert.notEqual(active.ativa.id, archivedRelease)
  await stop(server)
  const [result, live] = await Promise.all([
    restore(payload, recovery.id, targets[0].href, 'dev', 'isola'),
    publicManifest(),
  ])
  assert.deepEqual(live, active)
  assert.deepEqual(await publicManifest(), active)
  assert.equal(result.revocationsAfterBackup, 4)
  assert.equal(result.promotion, 'revisao_obrigatoria')
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-rec-check-'))
  const vault = new RecoveryStorage('dev')
  try {
    const runSQL = await postgres(targets[0], dir)
    const restored = JSON.parse(await query(runSQL, `SELECT json_build_object(
      'users', (SELECT count(*) FROM users WHERE perfil = 'regional' AND regional_id IS NOT NULL),
      'units', (SELECT count(*) FROM regionais),
      'members', (SELECT count(*) FROM membros),
      'versions', (SELECT count(*) FROM _agenda_v WHERE version__status = 'draft'),
      'media', (SELECT count(*) FROM midias WHERE otimizado IS NOT NULL),
      'mediaVersions', (SELECT count(*) FROM midias_versoes),
      'audit', (SELECT count(*) FROM poc_audit WHERE entidade = 'membros'),
      'locked', (SELECT bloqueado FROM poc_recovery_guard),
      'sessions', (SELECT count(*) FROM users_sessions),
      'jobs', (SELECT count(*) FROM publicacoes WHERE estado = 'quarentena'),
      'published', (SELECT count(*) FROM publicacoes WHERE estado = 'publicado' AND release = '${archivedRelease}')
    )`))
    assert.ok(restored.users === 2 && restored.units === 3 && restored.members === 2 &&
      restored.versions >= 1 && restored.media === 6 && restored.mediaVersions === 6 && restored.audit >= 2 && restored.published === 1)
    assert.deepEqual(result.cotas, { revisao: '2', regime: 'distribuido', validacao: 'revisao_obrigatoria' })
    assert.deepEqual(JSON.parse(await query(runSQL, 'SELECT poc_politica_cotas_json()')), quotaBackup)
    assert.equal(await query(runSQL, `WITH uso AS (
      SELECT regional_id,sum(tamanho) AS bytes FROM midias_cota_exp WHERE reservada OR utilizada GROUP BY regional_id
    ) SELECT coalesce(sum(uso.bytes),0)<=p.global AND NOT EXISTS (
      SELECT FROM uso u LEFT JOIN midias_cotas_unidades c ON c.unidade=u.regional_id
      WHERE u.bytes>CASE WHEN u.regional_id IS NULL THEN p.nacional ELSE coalesce(c.bytes,0) END
    ) FROM midias_politica_cotas p LEFT JOIN uso ON true GROUP BY p.id`), 't')
    assert.equal(await query(runSQL, `SELECT tamanho FROM midias WHERE id=${reservedForBackup} AND fase='reservada' AND digest IS NULL`), '256')
    assert.deepEqual(JSON.parse(await query(runSQL, mediaRecoveryState(event.id))), preservedMedia)
    assert.deepEqual(JSON.parse(await query(runSQL, `SELECT json_build_object('tamanho',c.tamanho,'tentativa',e.tentativa,
      'reservada',c.reservada,'utilizada',c.utilizada,'inconclusa',c.inconclusa)
      FROM midias_cota_exp c JOIN midias_envios_cota e ON e.midia_id=c.id WHERE c.id=${unresolvedForBackup.id}`)),
    { tamanho: 128, tentativa: unresolvedForBackup.tentativa, reservada: true, utilizada: false, inconclusa: true })
    assert.equal(await query(runSQL, 'SELECT public.poc_fronteira_objeto_midia()'), 'f')
    assert.ok(Number(await query(runSQL, 'SELECT count(*) FROM midias_autorizacoes')) >= 2)
    assert.equal((await mediaPool(payload).query('SELECT * FROM midias_revogacoes_evidencias')).rows.length, 0)
    const recoveredUse = JSON.parse(await query(runSQL, `
      SELECT json_build_object('uso',r.escopo->>'uso','evidencia',e.evidencia,'estado',a.estado)
      FROM midias_revogacoes r JOIN midias_revogacoes_evidencias e USING(id),
      LATERAL public.poc_estado_uso_midia((r.escopo->>'uso')::uuid,'site_institucional') a
      WHERE r.id='${revocation.release}'
    `))
    assert.deepEqual(recoveredUse, { uso: use.id, evidencia: 'referencia_restrita_recuperacao', estado: 'revogada' })
    const recoveredAuthor = await query(runSQL, `SELECT operador FROM poc_audit WHERE operacao='recuperar_retomada_midia'
      AND registro='${revocation.release}' AND correlacao='${auditResume.correlacao}'`)
    assert.equal(recoveredAuthor, String(auditResume.responsavel))
    assert.equal(restored.locked, true)
    assert.equal(result.reconciliacaoIncidentes, 'revisao_obrigatoria')
    assert.equal(await query(runSQL, `SELECT count(*) FROM midias_objetos_incidentes WHERE objeto_id='${capturedIncident}'`), '1')
    assert.equal(await query(runSQL, `SELECT count(*) FROM midias_objetos_incidentes WHERE objeto_id='${lateIncident}'`), '1')
    assert.equal(restored.sessions, 0)
    assert.ok(restored.jobs >= 1)
    assert.equal(await query(runSQL, `SELECT ativo FROM users WHERE id = ${author.id}`), 't')
    const recoveredDenials: string[] = JSON.parse(await query(runSQL,
      "SELECT json_agg(alvo ORDER BY alvo) FROM poc_recovery_revocations"))
    assert.deepEqual(recoveredDenials, [publicId, assetKey, legacyPeople.asset, 'b'.repeat(64)].sort())
    const archived = await vault.client.send(new GetObjectCommand({ Bucket: result.quarantine, Key: 'releases/manifest.json' }))
    const pointer = JSON.parse(await archived.Body!.transformToString())
    assert.equal(pointer.ativa.id, archivedRelease)
    assert.ok(pointer.revogados.includes('b'.repeat(64)))
    assert.ok(!pointer.revogados.includes(publicId))
    const board = await vault.client.send(new GetObjectCommand({
      Bucket: result.quarantine, Key: 'releases/' + fileKey(archivedRelease, 'diretoria'),
    }))
    const boardRows = JSON.parse(await board.Body!.transformToString()).dados
    assert.equal(boardRows[0].id, legacyPeople.publicDirectors[0])
    assert.equal(boardRows[0].capa.arquivo, legacyPeople.asset)
    const { chave, versao, origem, digest } = JSON.parse(await query(runSQL, `
      SELECT json_build_object('chave',r.chave,'versao',r.versao_fisica,'origem',o.versao_fisica,'digest',o.sha256)
      FROM midias m JOIN midias_objetos_vinculos b ON b.chave_logica=m.origem JOIN midias_objetos o ON o.id=b.objeto_id
      JOIN poc_recovery_midias_objetos r ON r.objeto_id=o.id WHERE m.tipo='video'
    `))
    assert.notEqual(versao, origem)
    const original = await vault.client.send(new GetObjectCommand({
      Bucket: result.quarantine, Key: chave, VersionId: versao,
    }))
    assert.equal(original.VersionId, versao)
    assert.equal(hash(await original.Body!.transformToByteArray()), digest)
    assert.equal(await query(runSQL, 'SELECT count(*) FROM midias_reaproveitamentos'), '1')
    assert.equal(await query(runSQL, `
      SELECT count(*) FROM midias m JOIN midias_objetos_vinculos b ON b.chave_logica=m.poster
      JOIN poc_recovery_midias_objetos r ON r.objeto_id=b.objeto_id WHERE m.tipo='video'
    `), '1')
    await assert.rejects(vault.client.send(new GetObjectCommand({ Bucket: result.quarantine, Key: 'manifest.json' })), { name: 'NoSuchKey' })
  } finally {
    vault.close()
    await rm(dir, { recursive: true, force: true })
  }
  console.info('MEDICAO_RESTAURACAO', JSON.stringify({ ...result, id: undefined, quarantine: undefined }))
})
