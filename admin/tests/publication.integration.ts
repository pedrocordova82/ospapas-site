import { mediaIdentity } from '../src/media/objects.ts'
import { fixtureMediaFile } from './media-fixture.ts'
import { seedLegacyActivities, seedLegacyPeople, seedLegacyRelease } from './legacy-people-fixture.ts'
import { connectFixture } from './fixture-db.ts'
import { assertDisposableDatabase } from '../src/experimental.ts'
import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { DeleteObjectCommand, HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3'
import { getPayload, type Payload } from 'payload'
import sharp from 'sharp'
import config from '../src/payload.config.ts'
import { RecoveryStorage } from '../src/security/recovery-storage.ts'
import { mediaPool } from '../src/media/model.ts'
import { closeStorage, fetchObject, storage, storeFile } from '../src/media/storage.ts'
import { workOnce } from '../src/media/worker.ts'
import { fileKey, hash, jsonBytes, type Environment, type Section } from '../src/publication/contract.ts'
import { loadPublication } from '../src/publication/consumer.ts'
import { readRevocations } from '../src/publication/journal.ts'
import { stableID } from '../src/publication/projection.ts'
import { ReleaseStore } from '../src/publication/store.ts'
import { publishOnce } from '../src/publication/worker.ts'

type Doc = { id: number; [key: string]: unknown }
type Session = { token: string }
type Enqueued = { id: number; release: string; estado: string }
type Row = { estado: string; erro: string | null; tentativas: number | string }
type Asset = { id: number; uuid: string; otimizado: string }
const exec = promisify(execFile)
assert.equal(process.env.POC_PUBLIC_ENV ?? 'dev', 'dev')
const password = randomBytes(24).toString('hex')
const currentStore = new ReleaseStore('dev')
const processes = new Set<ChildProcess>()
let payload: Payload
let dir: string
let bundle: string
let server: ChildProcess
let admin: string
let demo: string
let geral: Session
let df: Session
let rj: Session
let dfUnit: Doc
let rjUnit: Doc
let director: Doc
let nationalContent: Doc
let inactive: Doc
let agenda: Doc
let draft: Doc
let event: Doc
let privateEvent: Doc
let cover: Asset
let video: Asset
let dfCover: Asset
let firstRegion: Enqueued

async function start(args: string[], listenerName: 'PORT' | 'POC_PUBLIC_PORT', environment: Environment = 'dev') {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address === 'object')
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  const base = `http://127.0.0.1:${address.port}`
  const env: NodeJS.ProcessEnv = {
    ...process.env, [listenerName]: String(address.port), HOSTNAME: '127.0.0.1',
    POC_PUBLIC_ENV: environment, NODE_ENV: 'production', TMPDIR: dir,
  }
  delete env.POC_ADMIN_EMAIL
  delete env.POC_ADMIN_PASSWORD
  if (listenerName === 'POC_PUBLIC_PORT') {
    env.DATABASE_URL = 'postgresql://127.0.0.1:1/banco-indisponivel'
    delete env.PAYLOAD_SECRET
  }
  const processHandle = spawn(process.execPath, args, {
    cwd: listenerName === 'PORT' ? bundle : process.cwd(), env, stdio: 'ignore',
  })
  processes.add(processHandle)
  for (let attempt = 0; ; attempt++) {
    assert.ok(attempt < 90 && processHandle.exitCode === null, 'Servidor experimental não respondeu.')
    if ((await fetch(base + '/healthz').catch(() => undefined))?.ok) return { base, processHandle }
    await delay(80)
  }
}

async function stop(processHandle: ChildProcess) {
  if (processHandle.exitCode === null && processHandle.signalCode === null) {
    const ended = once(processHandle, 'exit')
    processHandle.kill('SIGTERM')
    await ended
  }
  processes.delete(processHandle)
}

async function api(path: string, session?: Session, method = 'GET', body?: object | Buffer, target = admin, key?: string, revision?: unknown) {
  const headers = new Headers()
  if (session) headers.set('Authorization', `JWT ${session.token}`)
  if (body) headers.set('Content-Type', Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json')
  if (key) headers.set('Idempotency-Key', key)
  if (revision !== undefined) headers.set('If-Match', JSON.stringify(revision))
  return fetch(`${target}/api/${path}`, {
    method, headers, body: Buffer.isBuffer(body) ? new Uint8Array(body) : body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })
}

async function expect(response: Response, wanted: number) {
  if (response.status !== wanted) {
    const path = new URL(response.url).pathname
    const message = (await response.json().catch(() => null))?.errors?.[0]?.message
    assert.fail(`${path}: HTTP ${response.status}, esperado ${wanted}. ${message ?? ''}`)
  }
  return response
}

async function json<T>(response: Response, wanted: number) {
  return (await expect(response, wanted)).json() as Promise<T>
}
const selected = (colecao: Section, doc: Doc) => ({ colecao, id: doc.id })
const publication = (...registros: ReturnType<typeof selected>[]) => ({ ambiente: 'dev', acao: 'publicar', registros })
const request = (intent: object, actor?: Session, key = randomBytes(12).toString('hex'), target = admin) =>
  api('publicacoes/solicitar', actor, 'POST', intent, target, key)
const enqueue = async (intent: object, actor = geral) => json<Enqueued>(await request(intent, actor), 202)
const retry = (job: Enqueued, user: Session) => api(`publicacoes/${job.id}/repetir`, user, 'POST')
const repeat = async (job: Enqueued, user = geral) => expect(await retry(job, user), 202)
const storedJob = async (job: Enqueued) => (await mediaPool(payload).query<Row>('SELECT estado, erro, tentativas FROM publicacoes WHERE id = $1', [job.id])).rows[0]

async function write(path: string, user: Session, data: object, update = false, revision?: unknown) {
  return (await json<{ doc: Doc }>(await api(path, user, update ? 'PATCH' : 'POST', data, admin, undefined, revision), update ? 200 : 201)).doc
}

async function signIn(email: string, pass: string, target = admin) {
  return json<Session>(await api('users/login', undefined, 'POST', { email, password: pass }, target), 200)
}

async function operator(regional?: Doc) {
  const email = `pub-operador-${randomBytes(8).toString('hex')}@example.invalid`
  const { id } = await write('users', geral, {
    nome: 'Operador fictício', email, password, perfil: regional ? 'regional' : 'geral', regional: regional?.id,
  })
  return { id, session: await signIn(email, password), signIn: () => signIn(email, password) }
}

async function asset(user: Session, tipo: 'imagem' | 'video', bytes: Buffer, regional?: number): Promise<Asset> {
  const reservation = await json<Asset>(await api('midias/reserva', user, 'POST', {
    arquivo: tipo === 'imagem' ? 'imagem-ficticia.png' : 'video-ficticio.mp4', tipo, tamanho: bytes.length, ...(regional === undefined ? {} : { regional }),
  }), 201)
  await expect(await api(`midias/${reservation.uuid}/envio`, user, 'PUT', bytes), 202)
  await workOnce(payload)
  return json<Asset>(await api(`midias/${reservation.id}`, user), 200)
}

const metadata = async () => {
  const value = await currentStore.pointer()
  assert.ok(value)
  return value
}
const publicBytes = async (path: string) =>
  Buffer.from(await (await expect(await fetch(`${demo}/${path}`), 200)).arrayBuffer())
const load = () => loadPublication(publicBytes, 'dev')
async function run(expected = 'publicado') {
  const result = await publishOnce(payload)
  assert.equal(result?.status, expected, JSON.stringify(result))
  if (result && 'rssKiB' in result) console.info('MEDICAO_PUBLICACAO', JSON.stringify(result))
  return result
}
const expire = (job: Enqueued) =>
  mediaPool(payload).query("UPDATE publicacoes SET expira = now() - interval '1 second' WHERE id = $1", [job.id])

async function failPreparation(job: Enqueued) {
  const result = await publishOnce(payload, 'dev', { beforeActivate: async () => { throw new Error('Preparo interrompido no teste.') } })
  assert.equal(result?.status, 'falhou')
  assert.equal((await storedJob(job)).erro, 'preparacao')
}

async function refuseActivation(job: Enqueued) {
  await run('falhou')
  assert.equal((await storedJob(job)).erro, 'autorizacao_revogada')
}

before(async () => {
  await assertDisposableDatabase()
  payload = await getPayload({ config })
  assert.equal((await payload.count({ collection: 'publicacoes', overrideAccess: true })).totalDocs, 0)
  dir = await mkdtemp(join(tmpdir(), 'ospapas-test-publicacao-'))
  bundle = join(dir, 'bundle')
  await cp('.next/standalone', bundle, { recursive: true })
  await cp('.next/static', join(bundle, '.next/static'), { recursive: true })
  const hosted = await start(['server.js'], 'PORT')
  server = hosted.processHandle
  admin = hosted.base
  demo = (await start(['scripts/publication-demo.ts'], 'POC_PUBLIC_PORT')).base
  geral = await signIn(process.env.POC_ADMIN_EMAIL!, process.env.POC_ADMIN_PASSWORD!)
  const suffix = randomBytes(5).toString('hex')
  dfUnit = await write('regionais', geral, {
    nome: 'Sede Brasília fictícia', slug: `pub-brasilia-${suffix}`, tipo: 'regional',
    whatsapp: '+55 61 0000-0000', localizacao: 'https://example.invalid/sede', ordem: 2,
  })
  rjUnit = await write('regionais', geral, {
    nome: 'Sede Rio fictícia', slug: `pub-rio-${suffix}`, tipo: 'regional', ordem: 1,
  })
  const createUser = async (name: string, unit: Doc) => {
    const email = `pub-${name}-${suffix}@example.invalid`
    await write('users', geral, { nome: 'Operador fictício', email, password, perfil: 'regional', regional: unit.id })
    return signIn(email, password)
  }
  df = await createUser('brasilia', dfUnit)
  rj = await createUser('rio', rjUnit)
  nationalContent = await write('regionais', geral, {
    nome: 'Unidade nacional fictícia', slug: 'pub-nacional', tipo: 'sede', ordem: 3, sobre: 'Descrição da unidade nacional',
  })
  inactive = await write('eventos', df, { titulo: 'Evento inativo fora da release', ativo: false })
  const dfPeer = await createUser('brasilia-outro', dfUnit)
  await write('eventos', dfPeer, { titulo: 'Rascunho de outro operador não selecionado' })
  director = await write('diretoria', geral, { cargo: 'Diretor fictício', ordem: 0, nomePublico: 'Diretora fictícia' })
  agenda = await write('agenda', df, {
    titulo: 'Agenda aprovada Brasília', _status: 'published', categoria: 1, organizador: 'Geral fictício',
    situacao: 'confirmado', periodo: { inicio: { ano: 2026 } },
  })
  draft = await write('agenda?draft=true', df, { titulo: 'Agenda em rascunho sigilosa', _status: 'draft' })
  const pixels = (background: string) => sharp({ create: { width: 120, height: 80, channels: 3, background } }).png().toBuffer()
  cover = await asset(df, 'imagem', await pixels('purple'))
  await expect(await api(`midias/${cover.uuid}/publicar`, df, 'POST', { alt: 'Retângulo roxo fictício' }), 200)
  dfCover = await asset(df, 'imagem', await pixels('red'))
  await expect(await api(`midias/${dfCover.uuid}/publicar`, df, 'POST', { alt: 'Retângulo vermelho fictício' }), 200)
  const rjCover = await asset(rj, 'imagem', await pixels('blue'))
  await expect(await api(`midias/${rjCover.uuid}/publicar`, rj, 'POST', { alt: 'Retângulo azul fictício' }), 200)
  await write(`regionais/${dfUnit.id}`, df, {
    sobre: 'Sede fictícia em Brasília', capaMidia: dfCover.id, altNoUso: 'Capa contextual da unidade de Brasília',
  }, true)
  await write(`regionais/${rjUnit.id}`, rj, { sobre: 'Sede fictícia no Rio', capaMidia: rjCover.id }, true)
  const nationalCover = await asset(geral, 'imagem', await pixels('brown'), nationalContent.id)
  await expect(await api(`midias/${nationalCover.uuid}/publicar`, geral, 'POST', { alt: 'Retângulo marrom fictício' }), 200)
  await write(`regionais/${nationalContent.id}`, geral, { capaMidia: nationalCover.id }, true)
  const privateAsset = await asset(df, 'imagem', await pixels('orange'))
  privateEvent = await write('eventos', df, { titulo: 'Evento com capa privada', capaMidia: privateAsset.id })
  const footage = join(dir, 'fixture.mp4')
  await exec('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=12',
    '-t', '1', '-threads', '2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', footage,
  ])
  video = await asset(df, 'video', await readFile(footage))
  await expect(await api(`midias/${video.uuid}/poster`, df, 'POST', { imagem: cover.id }), 200)
  await expect(await api(`midias/${video.uuid}/publicar`, df, 'POST', {}), 200)
  event = await write('eventos', df, { titulo: 'Evento regional fictício', categoria: 1, periodo: { inicio: { ano: 2026 } }, descricao: 'Evento fictício', capaMidia: cover.id, videoMidia: video.id })
})

after(async () => {
  await Promise.all([...processes].map(stop))
  closeStorage()
  await payload?.destroy()
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('A API recusa solicitações sem autorização, rascunhos e campos de autoridade', async () => {
  await expect(await request(publication(selected('sedes', dfUnit))), 403)
  await expect(await request(publication(selected('sedes', rjUnit)), df), 403)
  await expect(await request(publication(selected('diretoria', director)), df), 403)
  await expect(await request(publication(selected('agenda', draft)), df), 409)
  await expect(await request(publication(selected('eventos', privateEvent)), df), 409)
  await expect(await request(publication(selected('eventos', event)), df), 409)
  await expect(await request(publication(selected('agenda', agenda)), df), 409)
  await expect(await request({ ...publication(selected('sedes', dfUnit)), perfil: 'geral', regional: rjUnit.id }, df), 400)
  await expect(await request({ ...publication(selected('sedes', dfUnit)), ambiente: 'prd' }, df), 403)
  await expect(await request({ ambiente: 'dev', acao: 'revogar', alvo: 'a'.repeat(64) }, df), 403)
  await expect(await api('eventos', rj, 'POST', { titulo: 'Referência regional proibida', videoMidia: video.id }), 403)
  assert.equal((await mediaPool(payload).query('SELECT * FROM publicacoes')).rowCount, 0)
  assert.equal(await currentStore.pointer(), null)
  await expect(await fetch(demo + '/'), 503)
})

test('Seleção regional autorizada gera JSON tipado e mídia aprovada, sem outros rascunhos', async () => {
  await enqueue(publication(selected('sedes', rjUnit), selected('sedes', nationalContent)))
  await run()
  firstRegion = await enqueue(publication(
    selected('sedes', dfUnit), selected('eventos', inactive),
  ), df)
  assert.equal((await storedJob(firstRegion)).estado, 'pendente')
  await write(`regionais/${dfUnit.id}`, df, { sobre: 'Alteração posterior ainda sem aprovação' }, true)
  await write(`regionais/${rjUnit.id}`, rj, { sobre: 'Alteração do Rio ainda sem aprovação' }, true)
  await write(`agenda/${agenda.id}?draft=true`, df, { titulo: 'Revisão da agenda em rascunho', _status: 'draft' }, true)
  await run()
  const { snapshot, release } = await load()
  assert.equal(release, firstRegion.release)
  assert.deepEqual(snapshot.sedes.map(unit => unit.ordem), [1, 2, 3])
  assert.equal(snapshot.sedes[1].capa?.alt, 'Capa contextual da unidade de Brasília')
  assert.equal(snapshot.sedes[1].sobre, 'Sede fictícia em Brasília')
  assert.deepEqual(snapshot.agenda, [])
  assert.deepEqual(snapshot.eventos, [])
  assert.deepEqual(snapshot.membros, [])
  assert.deepEqual(snapshot.diretoria, [])
  const serialized = JSON.stringify(snapshot)
  assert.doesNotMatch(serialized, /@example|hash|session|privado\/|capaMidia|videoMidia|expira|operador|regional_id|Rascunho|sem aprovação/i)
  const get = async (asset: Asset) => Buffer.from(await (await fixtureMediaFile(mediaPool(payload), asset.otimizado)).Body!.transformToByteArray())
  await seedLegacyActivities(payload, currentStore, {
    agenda: agenda.id, event: event.id, unit: dfUnit.id, cover: await get(cover), video: await get(video),
  })
  const legacy = await load()
  const media = legacy.snapshot.eventos[0]
  assert.ok(media.video && media.capa)
  assert.equal(media.capa.arquivo, media.video.poster.arquivo)
  assert.equal(hash(await publicBytes(media.video.arquivo)), media.video.arquivo.split('/')[1].split('.')[0])
  assert.equal(hash(await publicBytes(media.capa.arquivo)), media.capa.arquivo.split('/')[1].split('.')[0])
  await expect(await fetch(demo + '/privado/originais/' + cover.uuid), 404)
  await expect(await fetch(demo + '/privado/derivados/' + cover.uuid + '/1/otimizado'), 404)
  const html = (await publicBytes('')).toString()
  assert.match(html, /Sede Brasília fictícia.*55 61 0000-0000.*Agenda legada Brasília.*Evento regional fictício/s)
  assert.equal((await storedJob(firstRegion)).estado, 'publicado')
})

test('Agenda e Eventos legados podem ser retirados e restaurados sem preencher dados editoriais', async () => {
  const prior = await load()
  const choices = publication(selected('agenda', agenda), selected('eventos', event))
  await write(`agenda/${agenda.id}`, df, { _status: 'published', ativo: false, periodo: null }, true)
  await write(`eventos/${event.id}`, df, { ativo: false, periodo: null }, true)
  await expect(await request(choices, rj), 403)
  const withdrawal = await enqueue(choices, df)
  await run()
  const after = await load()
  assert.equal(after.release, withdrawal.release)
  assert.deepEqual(after.snapshot.agenda, [])
  assert.deepEqual(after.snapshot.eventos, [])
  assert.deepEqual(after.snapshot.sedes, prior.snapshot.sedes)
  const intent = { ambiente: 'dev', acao: 'restaurar', release: prior.release }
  await expect(await request(intent, df), 403)
  const restore = await enqueue(intent)
  await run()
  assert.deepEqual(await load(), { ...prior, release: restore.release })
  await write(`eventos/${event.id}`, df, { ativo: true }, true)
})

test('Duplicatas concorrentes enfileiram uma intenção e o trabalhador serializa jobs', async () => {
  const key = randomBytes(12).toString('hex')
  const intent = publication(selected('sedes', dfUnit))
  const accepted = await Promise.all([
    request(intent, df, key).then(response => json<Enqueued>(response, 202)),
    request(intent, df, key).then(response => json<Enqueued>(response, 202)),
  ])
  assert.deepEqual(accepted[0], accepted[1])
  await expect(await request(publication(selected('eventos', inactive)), df, key), 409)
  const third = await enqueue(publication(selected('sedes', rjUnit)), rj)
  const result = await Promise.all([publishOnce(payload), publishOnce(payload)])
  assert.equal(result.filter(outcome => outcome?.status === 'publicado').length, 1)
  await run()
  assert.equal((await storedJob(third)).estado, 'publicado')
  assert.deepEqual((await load()).snapshot.sedes.map(row => row.sobre).filter(title => title.includes('sem aprovação')).sort(), [
    'Alteração do Rio ainda sem aprovação', 'Alteração posterior ainda sem aprovação',
  ])
})

test('Consumidor fixa a release em obediência ao manifesto durante uma ativação concorrente', async () => {
  const prior = await load()
  await write(`regionais/${dfUnit.id}`, df, { sobre: 'Nome da nova release' }, true)
  const next = await enqueue(publication(selected('sedes', dfUnit)), df)
  let switched = false
  const pinned = await loadPublication(async key => {
    const bytes = await publicBytes(key)
    if (key === 'manifest.json' && !switched) {
      switched = true
      await run()
    }
    return bytes
  }, 'dev')
  assert.deepEqual(pinned, prior)
  const fresh = await load()
  assert.equal(fresh.release, next.release)
  assert.ok(fresh.snapshot.sedes.some(row => row.sobre === 'Nome da nova release'))
})

async function assertReleasePreserved(original: Awaited<ReturnType<typeof metadata>>) {
  const current = await metadata()
  assert.deepEqual(current.value.ativa, original.value.ativa)
  assert.deepEqual(current.value.anteriores, original.value.anteriores)
  assert.deepEqual(current.value.revogados, original.value.revogados)
  assert.equal(current.value.bloqueio, undefined)
  assert.ok((current.value.revisao ?? 0) >= (original.value.revisao ?? 0))
}

test('Falha de preparo preserva release ativa, esconde objetos incompletos e permite repetição', async () => {
  const old = await metadata()
  const before = await load()
  const pending = await enqueue(publication(selected('sedes', dfUnit)), df)
  const storageBefore = await storage().client.send(new ListObjectsV2Command({ Bucket: currentStore.buckets.media }))
  const failed = await publishOnce(payload, 'dev', { beforeActivate: async () => { throw new Error('Falha fictícia de preparo.') } })
  assert.equal(failed?.status, 'falhou')
  assert.equal((await storedJob(pending)).estado, 'falhou')
  assert.deepEqual(await metadata(), old)
  assert.deepEqual(await load(), before)
  const manifest = fileKey(pending.release, 'manifest')
  assert.ok((await currentStore.read('releases', manifest)).bytes.length > 0)
  await expect(await fetch(demo + '/' + manifest), 404)
  await repeat(pending)
  const retry = await run()
  assert.ok(retry && 'reused' in retry && typeof retry.reused === 'number' && retry.reused >= 6)
  const storageAfter = await storage().client.send(new ListObjectsV2Command({ Bucket: currentStore.buckets.media }))
  assert.deepEqual(storageAfter.Contents, storageBefore.Contents)
  assert.equal((await storedJob(pending)).estado, 'publicado')
})

test('Derivado ausente ou incompatível e perda de aprovação da capa impedem a ativação', async () => {
  const old = await metadata()
  const pending = await enqueue(publication(selected('sedes', dfUnit)), df)
  await expect(await api(`midias/${dfCover.uuid}/retirar-aprovacao`, geral, 'POST'), 200)
  await run('falhou')
  assert.equal((await storedJob(pending)).erro, 'midia_invalida')
  await expect(await api(`midias/${dfCover.uuid}/publicar`, df, 'POST', { alt: 'Retângulo vermelho fictício' }), 200)
  await assertReleasePreserved(old)
  const afterApproval = await metadata()
  await repeat(pending)
  await run('falhou')
  assert.equal((await storedJob(pending)).erro, 'autorizacao_midia_revogada')
  const unit = await write('regionais', geral, { nome: 'Sede para ensaio de integridade', tipo: 'regional', slug: 'pub-incidente-fisico' })
  const pixels = await sharp({ create: { width: 35, height: 29, channels: 3, background: 'firebrick' } }).png().toBuffer()
  const candidate = await asset(geral, 'imagem', pixels, unit.id)
  await expect(await api(`midias/${candidate.uuid}/publicar`, geral, 'POST', { alt: 'Capa para o ensaio de integridade' }), 200)
  const selection = await write(`regionais/${unit.id}`, geral, { sobre: 'Descrição fictícia', capaMidia: candidate.id }, true)
  const confirmed = await enqueue(publication(selected('sedes', selection)))
  const pool = mediaPool(payload)
  const identity = await mediaIdentity(pool, candidate.otimizado)
  assert.ok(identity)
  const saved = await fixtureMediaFile(pool, candidate.otimizado)
  const backup = join(dir, 'backup.webp')
  const corrupted = join(dir, 'corrompido.webp')
  await writeFile(backup, Buffer.from(await saved.Body!.transformToByteArray()))
  await writeFile(corrupted, Buffer.from('bytes diferentes da versão confirmada'))
  const { client: privateStorage, bucket: privateBucket } = storage()
  const removeVersion = (VersionId?: string) => privateStorage.send(new DeleteObjectCommand({
    Bucket: privateBucket, Key: identity.chave, VersionId,
  }))

  const versions: string[] = []
  const retainID = (id?: string) => { assert.ok(id); versions.push(id) }
  const result = await publishOnce(payload, 'dev', { beforeActivate: async () => {
    retainID((await removeVersion()).VersionId)
    retainID((await storeFile(identity.chave, corrupted, 'image/webp')).VersionId)
  } })
  assert.equal(result?.status, 'falhou')
  assert.equal((await storedJob(confirmed)).erro, 'midia_invalida')
  assert.deepEqual(await metadata(), afterApproval)
  assert.equal(await mediaIdentity(pool, candidate.otimizado).then(o => o.incidente), true)

  retainID((await removeVersion()).VersionId)
  const replaced = await storeFile(identity.chave, backup, 'image/webp')
  retainID(replaced.VersionId)
  assert.notEqual(replaced.VersionId, identity.versao_fisica)
  await repeat(confirmed)
  await run('falhou')
  assert.deepEqual(await metadata(), afterApproval)
  for (const version of versions.reverse()) await removeVersion(version)
  assert.equal((await privateStorage.send(new HeadObjectCommand({ Bucket: privateBucket, Key: identity.chave }))).VersionId,
    identity.versao_fisica)
  assert.deepEqual(Buffer.from(await (await fetchObject(identity.chave, undefined, identity.versao_fisica))
    .Body!.transformToByteArray()), await readFile(backup))
  await repeat(confirmed)
  await run('falhou')
  assert.equal((await storedJob(confirmed)).erro, 'midia_invalida')
  await expect(await api(`midias/${candidate.uuid}/arquivo/otimizado`, geral), 404)
  assert.deepEqual(await metadata(), afterApproval)
  assert.equal(Number((await pool.query('SELECT count(*) FROM midias_objetos_incidentes WHERE objeto_id=$1', [identity.id])).rows[0].count), 1)
  const active = await load()
  assert.ok((await publicBytes(active.snapshot.sedes.find(row => row.id === stableID('sedes', dfUnit.id))!.capa!.arquivo)).length)

  const missingPixels = await sharp({ create: { width: 41, height: 33, channels: 3, background: 'ivory' } }).png().toBuffer()
  const unavailable = await asset(geral, 'imagem', missingPixels, unit.id)
  await expect(await api(`midias/${unavailable.uuid}/publicar`, geral, 'POST', { alt: 'Capa ausente no ensaio' }), 200)
  const otherSelection = await write(`regionais/${unit.id}`, geral, { capaMidia: unavailable.id }, true)
  const missingJob = await enqueue(publication(selected('sedes', otherSelection)))
  const missingIdentity = await mediaIdentity(pool, unavailable.otimizado)
  await privateStorage.send(new DeleteObjectCommand({ Bucket: privateBucket, Key: missingIdentity.chave }))
  await run('falhou')
  assert.equal((await storedJob(missingJob)).erro, 'midia_ausente')
  assert.deepEqual(await metadata(), afterApproval)
})

test('CAS rejeita ETag divergente e jobs antigos não substituem uma release mais nova', async () => {
  const job = await enqueue(publication(selected('sedes', dfUnit)), df)
  const before = await metadata()
  const rejected = await publishOnce(payload, 'dev', { beforeActivate: async () => {
    await currentStore.activate(jsonBytes({ ...before.value, ativadaEm: '2000-01-01T00:00:00.000Z' }), before.etag)
  } })
  assert.equal(rejected?.status, 'falhou')
  assert.equal((await storedJob(job)).erro, 'conflito_manifesto')
  assert.equal((await metadata()).value.ativa.id, before.value.ativa.id)
  const newer = await enqueue(publication(selected('sedes', rjUnit)), rj)
  await run()
  await repeat(job)
  await run('falhou')
  assert.equal((await storedJob(job)).erro, 'release_obsoleta')
  assert.equal((await load()).release, newer.release)
})

test('A retomada reconcilia uma ativação concluída mesmo quando o operador foi desativado', async () => {
  const author = await operator(dfUnit)
  const job = await enqueue(publication(selected('sedes', dfUnit)), author.session)
  const interrupted = await publishOnce(payload, 'dev', { afterActivate: async () => {
    throw new Error('Gravação de estado interrompida no teste.')
  } })
  assert.equal(interrupted?.status, 'processando')
  const active = await metadata()
  assert.equal(active.value.ativa.id, job.release)
  assert.equal((await storedJob(job)).estado, 'processando')
  await write(`users/${author.id}`, geral, { ativo: false }, true)
  const successor = await enqueue(publication(selected('sedes', dfUnit)), df)
  assert.equal(await publishOnce(payload), undefined)
  await expire(job)
  await run('reconciliado')
  await assertReleasePreserved(active)
  assert.equal((await storedJob(job)).estado, 'publicado')
  await run()
  assert.equal((await load()).release, successor.release)
})

test('Depois de encerrar o worker em execução, o próximo recupera a lease vencida', async () => {
  const job = await enqueue(publication(selected('sedes', dfUnit)), df)
  const before = await metadata()
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { getPayload } from 'payload'
    import config from './src/payload.config.ts'
    import { publishOnce } from './src/publication/worker.ts'
    const payload = await getPayload({ config })
    await publishOnce(payload, 'dev', { beforeActivate: async () => {
      console.info('TESTE_RELEASE_PREPARADA')
      await new Promise(resolve => setTimeout(resolve, 30000))
    } })
  `], { stdio: ['ignore', 'pipe', 'ignore'] })
  const ended = once(child, 'exit')
  try {
    let text = ''
    const prepared = (async () => {
      for await (const chunk of child.stdout) {
        text += String(chunk)
        if (text.includes('TESTE_RELEASE_PREPARADA')) return true
      }
      return false
    })()
    assert.equal(await Promise.race([prepared, delay(15_000, false, { ref: false })]), true)
    assert.equal((await storedJob(job)).estado, 'processando')
  } finally {
    child.kill('SIGKILL')
    await ended
  }
  assert.deepEqual(await metadata(), before)
  await expire(job)
  await run()
  assert.equal((await load()).release, job.release)
})

test('A perda do perfil Geral bloqueia repetição e ativação de rollback, revogação e conteúdo nacional', async () => {
  const author = await operator()
  const active = await metadata()
  const intents = [
    { ambiente: 'dev', acao: 'restaurar', release: active.value.anteriores[0].id },
    { ambiente: 'dev', acao: 'revogar', alvo: 'a'.repeat(64) },
    publication(selected('sedes', nationalContent)),
  ]
  const failed = []
  const pending = []
  for (const intent of intents) {
    const job = await enqueue(intent, author.session)
    await failPreparation(job)
    failed.push(job)
  }
  for (const intent of intents) pending.push(await enqueue(intent, author.session))

  await write(`users/${author.id}`, geral, { perfil: 'regional', regional: dfUnit.id }, true)
  const regional = await author.signIn()
  for (const job of failed) {
    await expect(await api(`publicacoes/${job.id}`, regional), 200)
    await expect(await retry(job, regional), 403)
    await expect(await retry(job, geral), 403)
    assert.equal((await storedJob(job)).erro, 'preparacao')
  }
  for (const job of pending) await refuseActivation(job)
  await assertReleasePreserved(active)
})

test('A troca de regional bloqueia publicação e repetição até a recuperação do acesso', async () => {
  const author = await operator(dfUnit)
  const active = await metadata()
  const intent = publication(selected('sedes', dfUnit))
  const failed = await enqueue(intent, author.session)
  await failPreparation(failed)
  const pending = await enqueue(intent, author.session)

  await write(`users/${author.id}`, geral, { regional: rjUnit.id }, true)
  await expect(await retry(failed, await author.signIn()), 403)
  await expect(await retry(failed, geral), 403)
  assert.equal((await storedJob(failed)).estado, 'falhou')
  await refuseActivation(pending)
  await assertReleasePreserved(active)

  await write(`users/${author.id}`, geral, { regional: dfUnit.id }, true)
  await repeat(pending, await author.signIn())
  await run()
  assert.equal((await load()).release, pending.release)
})

test('A desativação da conta bloqueia publicação pendente e repetição mesmo solicitada pelo Geral', async () => {
  const author = await operator(dfUnit)
  const active = await metadata()
  const intent = publication(selected('sedes', dfUnit))
  const failed = await enqueue(intent, author.session)
  await failPreparation(failed)
  const pending = await enqueue(intent, author.session)

  await write(`users/${author.id}`, geral, { ativo: false }, true)
  await expect(await retry(failed, author.session), 403)
  await expect(await retry(failed, geral), 403)
  assert.equal((await storedJob(failed)).estado, 'falhou')
  await refuseActivation(pending)
  await assertReleasePreserved(active)
})

test('A perda de acesso ao registro selecionado bloqueia repetição e ativação', async () => {
  const active = await metadata()
  const moved = await write('membros', df, { patente: 2, ordem: 0, titulo: 'Membro transferido antes da ativação', ativo: false })
  const intent = publication(selected('membros', moved))
  const failed = await enqueue(intent, df)
  await failPreparation(failed)
  const pending = await enqueue(intent, df)

  await write(`membros/${moved.id}`, geral, { regional: rjUnit.id }, true)
  await expect(await retry(failed, df), 403)
  await expect(await retry(failed, geral), 403)
  assert.equal((await storedJob(failed)).estado, 'falhou')
  await refuseActivation(pending)
  await assertReleasePreserved(active)
})

test('A ativação aguarda uma mudança concorrente na conta e valida a versão confirmada', async () => {
  const author = await operator(dfUnit)
  const active = await metadata()
  const job = await enqueue(publication(selected('sedes', dfUnit)), author.session)
  const pool = mediaPool(payload)
  const editor = await connectFixture(payload)
  const prepared = Promise.withResolvers<void>()
  let worker: ReturnType<typeof publishOnce> | undefined
  try {
    await editor.query('BEGIN')
    // O fixture injeta a escrita externa de uma instalação legada para testar a revalidação.
    await editor.query("SET LOCAL session_replication_role = 'replica'")
    const { rows: [backend] } = await editor.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    worker = publishOnce(payload, 'dev', { beforeActivate: async () => {
      await editor.query('UPDATE users SET ativo = false WHERE id = $1', [author.id])
      prepared.resolve()
    } })
    await Promise.race([prepared.promise, worker])
    let waiting = false
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows: [state] } = await pool.query<{ waiting: boolean }>(`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting
      `, [backend.pid])
      waiting = state.waiting
      if (waiting) break
      await delay(20)
    }
    assert.ok(waiting, 'A leitura final deve aguardar o bloqueio da conta.')
    assert.deepEqual(await metadata(), active)
    await editor.query('COMMIT')
    assert.equal((await worker)?.status, 'falhou')
  } finally {
    await editor.query('ROLLBACK')
    await editor.end()
    await worker
  }
  assert.equal((await storedJob(job)).erro, 'autorizacao_revogada')
  assert.deepEqual(await metadata(), active)
})

test('Rollback autorizado produz nova revisão e revogação bloqueia releases históricas e objetos', async () => {
  const current = await metadata()
  const old = current.value.anteriores[0]
  assert.ok(old)
  await expect(await request({ ambiente: 'dev', acao: 'restaurar', release: old.id }, df), 403)
  const rollback = await enqueue({ ambiente: 'dev', acao: 'restaurar', release: old.id })
  await run()
  const restored = await load()
  assert.equal(restored.release, rollback.release)
  const key = restored.snapshot.eventos.find(row => row.capa)!.capa!.arquivo
  const revoked = await enqueue({ ambiente: 'dev', acao: 'revogar', alvo: key })
  await run()
  const fresh = await load()
  assert.equal(fresh.release, revoked.release)
  assert.deepEqual(fresh.snapshot.eventos, restored.snapshot.eventos.filter(row => row.capa?.arquivo !== key))
  await expect(await fetch(demo + '/' + key), 404)
  await expect(await fetch(demo + '/' + fileKey(rollback.release, 'eventos')), 404)
  const denied = await enqueue({ ambiente: 'dev', acao: 'restaurar', release: rollback.release })
  await run('falhou')
  assert.equal((await storedJob(denied)).erro, 'restauracao_indisponivel')
  await expect(await request(publication(selected('eventos', event)), df), 409)
  assert.equal((await load()).release, revoked.release)
})

test('HML e PRD usam destinos separados e não aceitam o ambiente de outro perfil', async () => {
  const hmlStore = new ReleaseStore('hml')
  const prdStore = new ReleaseStore('prd')
  await hmlStore.prepare()
  await prdStore.prepare()
  const hmlVault = new RecoveryStorage('hml')
  try { await hmlVault.prepare() } finally { hmlVault.close() }
  const dev = await metadata()
  const hml = await start(['server.js'], 'PORT', 'hml')
  const hmlUser = await signIn(process.env.POC_ADMIN_EMAIL!, process.env.POC_ADMIN_PASSWORD!, hml.base)
  await expect(await request(publication(selected('diretoria', director)), hmlUser, undefined, hml.base), 403)
  await expect(await request({ ...publication(selected('diretoria', director)), ambiente: 'prd' }, hmlUser, undefined, hml.base), 403)
  const accepted = await json<Enqueued>(await request({
    ...publication(selected('sedes', nationalContent)), ambiente: 'hml',
  }, hmlUser, undefined, hml.base), 202)
  await assert.rejects(() => publishOnce(payload, 'hml'))
  assert.equal(await hmlStore.pointer(), null)
  process.env.POC_PUBLIC_ENV = 'hml'
  try {
    await assert.rejects(() => publishOnce(payload, 'prd'))
    await run('falhou')
    assert.equal((await storedJob(accepted)).erro, 'midia_invalida')
    assert.equal(await hmlStore.pointer(), null)
    const localUnit = await write('regionais', geral, {
      nome: 'Sede do ensaio isolado', tipo: 'regional', slug: 'hml-ensaio-ficticio',
    })
    const bytes = await sharp({ create: { width: 21, height: 24, channels: 3, background: 'orchid' } }).png().toBuffer()
    const hmlAsset = await json<{ id: number; uuid: string }>(
      await api('midias/reserva', hmlUser, 'POST', { arquivo: 'hml.png', tipo: 'imagem', tamanho: bytes.length, regional: localUnit.id }, hml.base), 201)
    await expect(await api(`midias/${hmlAsset.uuid}/envio`, hmlUser, 'PUT', bytes, hml.base), 202)
    await workOnce(payload)
    await expect(await api(`midias/${hmlAsset.uuid}/publicar`, hmlUser, 'POST', { alt: 'Sede no ensaio local' }, hml.base), 200)
    const localContent = (await json<{ doc: Doc }>(await api(`regionais/${localUnit.id}`, hmlUser, 'PATCH',
      { sobre: 'Descrição fictícia do ensaio', capaMidia: hmlAsset.id }, hml.base), 200)).doc
    const isolated = await json<Enqueued>(await request({
      ...publication(selected('sedes', localContent)), ambiente: 'hml',
    }, hmlUser, undefined, hml.base), 202)
    await run()
    assert.equal((await hmlStore.pointer())?.value.ativa.id, isolated.release)
  } finally {
    process.env.POC_PUBLIC_ENV = 'dev'
  }
  assert.equal(await prdStore.pointer(), null)
  assert.deepEqual(await metadata(), dev)
  await stop(hml.processHandle)
})

test('publicação valida rascunhos e bloqueia projeção v1 sem página própria', async () => {
  const unit = await write('regionais', geral, { nome: 'Rascunho de sede', tipo: 'regional', slug: 'pub-rascunho' })
  await expect(await request(publication(selected('sedes', unit)), geral), 409)
  const representative = await write('regionais', geral, {
    nome: 'Representação', slug: 'pub-representacao', tipo: 'subsede_representativa',
  })
  await expect(await request(publication(selected('sedes', representative)), geral), 409)
  await write(`regionais/${representative.id}`, geral, {
    cidade: 'Cidade fictícia', estado: 'DF', representantes: [{ referenciaHistorica: 'Referência fictícia' }],
  }, true)
  await expect(await request(publication(selected('sedes', representative)), geral), 409)

  const previous = await metadata()
  const job = await enqueue(publication(selected('sedes', rjUnit)))
  await write(`regionais/${rjUnit.id}`, geral, { paginaPropria: false }, true)
  await run('falhou')
  assert.equal((await storedJob(job)).erro, 'unidade_invalida')
  assert.deepEqual(await metadata(), previous)
  await write(`regionais/${rjUnit.id}`, geral, { paginaPropria: true }, true)
})

test('Geral publica página própria representativa com capa e alt revalidados', async () => {
  const unit = await write('regionais', geral, {
    nome: 'Representação com página', tipo: 'subsede_representativa', slug: 'pub-representacao-com-pagina', paginaPropria: true,
  })
  const publishUnit = publication(selected('sedes', unit))
  const refusal = async (message: RegExp) => {
    const response = await expect(await request(publishUnit, geral), 409)
    assert.match((await response.json()).errors[0].message, message)
  }
  const png = await sharp({ create: { width: 32, height: 24, channels: 3, background: 'olive' } }).png().toBuffer()
  const image = await asset(geral, 'imagem', png, unit.id)
  const path = `regionais/${unit.id}`
  await write(path, geral, { sobre: 'Descrição da representação' }, true)
  await refusal(/descrição e capa/i)
  await write(path, geral, { sobre: '', capaMidia: image.id }, true)
  await refusal(/descrição e capa/i)
  await write(path, geral, { sobre: 'Descrição da representação' }, true)

  await expect(await api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: '---' }), 400)
  await refusal(/capa deve estar aprovada/i)
  const standard = 'Retângulo verde-oliva'
  await expect(await api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: standard }), 200)
  await enqueue(publishUnit)
  await run()
  const projected = async () => (await load()).snapshot.sedes.find(row => row.slug === unit.slug)
  assert.equal((await projected())?.tipo, 'subsede_representativa')
  assert.equal((await projected())?.capa?.alt, standard)

  await write(path, geral, { altNoUso: ' --- ' }, true)
  await refusal(/texto alternativo descritivo/i)
  const contextual = 'Identificação visual da representação fictícia'
  await write(path, geral, { altNoUso: contextual }, true)
  await enqueue(publishUnit)
  await run()
  assert.equal((await projected())?.capa?.alt, contextual)

  const previous = await metadata()
  const pending = await enqueue(publishUnit)
  const result = await publishOnce(payload, 'dev', {
    beforeActivate: async () => {
      await expect(await api(`midias/${image.uuid}/retirar-aprovacao`, geral, 'POST'), 200)
    },
  })
  assert.equal(result?.status, 'falhou')
  assert.equal((await storedJob(pending)).erro, 'midia_invalida')
  await assertReleasePreserved(previous)
})

test('fotografias, alt e autonomia são validados antes do bloqueio de publicação v1', async () => {
  const fieldError = async (selection: ReturnType<typeof selected>, session: Session, message: RegExp) => {
    const response = await expect(await request(publication(selection), session), 409)
    assert.match((await response.json()).errors[0].message, message)
  }
  const person = await write('membros', df, { titulo: 'Pessoa com fotografia', cargo: 'Função fictícia', patente: 2, ordem: 1 })
  await fieldError(selected('membros', person), df, /fotografia aprovada/i)
  const pixels = (background: string) => sharp({ create: { width: 36, height: 24, channels: 3, background } }).png().toBuffer()
  const regionalPhoto = await asset(df, 'imagem', await pixels('pink'))
  const nationalPhoto = await asset(geral, 'imagem', await pixels('gold'))
  await write(`membros/${person.id}`, df, { fotoMidia: regionalPhoto.id }, true)
  await fieldError(selected('membros', person), df, /fotografia aprovada/i)
  await expect(await api(`midias/${regionalPhoto.uuid}/publicar`, df, 'POST', { alt: 'Imagem rosa' }), 200)
  await write(`membros/${person.id}`, df, { altNoUso: '---' }, true)
  await fieldError(selected('membros', person), df, /contextual descritivo/i)
  await write(`membros/${person.id}`, df, { altNoUso: 'Retrato no fundo rosa' }, true)
  await fieldError(selected('membros', person), df, /contrato público v1/i)
  await expect(await api(`membros/${person.id}`, geral, 'PATCH', { regional: rjUnit.id }), 403)
  await expect(await api('diretoria', geral, 'POST', {
    reaproveitarMembro: person.id, ordem: 0, capaMidia: regionalPhoto.id,
  }), 403)
  const independent = await write('diretoria', geral, { reaproveitarMembro: person.id, ordem: 0 })
  await fieldError(selected('diretoria', independent), geral, /fotografia aprovada/i)
  const reserved = await json<Asset>(await api('midias/reserva', geral, 'POST', {
    arquivo: 'foto-nacional-pendente.png', tipo: 'imagem', tamanho: 256,
  }), 201)
  const directorPath = `diretoria/${independent.id}`
  await expect(await api(directorPath, geral, 'PATCH', { capaMidia: reserved.id }), 403)
  await expect(await api(directorPath, df, 'PATCH', { capaMidia: nationalPhoto.id }), 403)
  const savedDraft = await write(directorPath, geral, { capaMidia: nationalPhoto.id }, true)
  assert.equal(savedDraft.capaMidia, nationalPhoto.id)
  assert.equal(savedDraft.altNoUso, null)
  await fieldError(selected('diretoria', independent), geral, /fotografia aprovada/i)
  await expect(await api(`midias/${nationalPhoto.uuid}/publicar`, geral, 'POST', { alt: '---' }), 400)
  await fieldError(selected('diretoria', independent), geral, /fotografia aprovada/i)
  await expect(await api(`midias/${nationalPhoto.uuid}/publicar`, geral, 'POST', { alt: 'Imagem dourada' }), 200)
  await write(directorPath, geral, { altNoUso: '---' }, true)
  await fieldError(selected('diretoria', independent), geral, /contextual descritivo/i)
  await write(directorPath, geral, { altNoUso: 'Retrato com fundo dourado' }, true)
  await fieldError(selected('diretoria', independent), geral, /contrato público v1/i)
  await write(`membros/${person.id}`, geral, { regional: rjUnit.id, fotoMidia: null, titulo: 'Pessoa transferida', ativo: false }, true)
  await expect(await api(`midias/${regionalPhoto.uuid}/arquivo/otimizado`, rj), 404)
  const saved = await json<Doc>(await api(`diretoria/${independent.id}?depth=0`, geral), 200)
  assert.equal(saved.membro, person.id)
  assert.equal(saved.capaMidia, nationalPhoto.id)
  assert.equal(saved.nomePublico, 'Pessoa com fotografia')
  assert.equal(saved.regional, dfUnit.id)
  assert.equal(saved.ativo, true)
})

test('representante inativo permanece registrado e bloqueia nova publicação da unidade', async () => {
  const person = await write('membros', rj, { titulo: 'Representante para publicação', patente: 2, ordem: 1 })
  const path = `regionais/${rjUnit.id}`
  await write(path, geral, { representantes: [{ membro: person.id }] }, true)
  const requestBody = publication(selected('sedes', rjUnit))
  const prepared = await enqueue(requestBody)
  const previous = await metadata()
  const result = await publishOnce(payload, 'dev', {
    beforeActivate: async () => { await write(`membros/${person.id}`, rj, { ativo: false }, true) },
  })
  assert.equal(result?.status, 'falhou')
  assert.equal((await storedJob(prepared)).erro, 'representante_inativo')
  await assertReleasePreserved(previous)
  await expect(await request(requestBody, geral), 409)
  assert.equal(((await json<Doc>(await api(path, geral), 200)).representantes as Doc[])[0].membro, person.id)
  await write(path, geral, { representantes: [{ referenciaHistorica: 'Representação anterior' }] }, true)
})

test('worker recusa trabalhos v1 legados pendentes para pessoas, Agenda e Eventos ativos', async () => {
  const person = await write('membros', df, { titulo: 'Membro de trabalho legado', patente: 2, ordem: 0 })
  const activeAgenda = await write(`agenda/${agenda.id}`, df, { ativo: true, _status: 'published', periodo: { inicio: { ano: 2026 } } }, true)
  const previous = await metadata()
  const pool = mediaPool(payload)
  const { rows: [operator] } = await pool.query('SELECT id FROM users WHERE email = $1', [process.env.POC_ADMIN_EMAIL])
  const regional = stableID('sedes', dfUnit.id)
  for (const [colecao, doc] of [['membros', person], ['agenda', activeAgenda], ['eventos', event]] as const) {
    const id = stableID(colecao, doc.id)
    const dado = colecao === 'membros'
      ? { id, regional, nome: 'Membro de trabalho legado', patente: 'Cardeal' }
      : { id, regional, titulo: 'Trabalho legado de atividade' }
    const intent = { acao: 'publicar', registros: [{ colecao, id, sourceId: doc.id, unidade: dfUnit.id, dado }] }
    const { rows: [job] } = await pool.query<Enqueued>(`
      INSERT INTO publicacoes (chave, assinatura, release, ambiente, operador, estado, pedido)
      VALUES ($1, $2, $3, 'dev', $4, 'pendente', $5) RETURNING id, release, estado
    `, [randomUUID(), hash(jsonBytes(intent)), randomUUID(), operator.id, intent])
    await run('falhou')
    assert.equal((await storedJob(job)).erro, 'contrato_publico_incompativel')
    await assertReleasePreserved(previous)
  }
})

test('releases v1 de pessoas preservam leitura, retirada, restauração autorizada e revogação', async () => {
  const member = await write('membros', df, { titulo: 'Pessoa para retirada', patente: 2, ordem: 0 })
  const board = await write('diretoria', geral, { nomePublico: 'Diretora para retirada', cargo: 'Diretora', ordem: 1 })
  const legacy = await seedLegacyPeople(payload, currentStore, {
    member: member.id, unit: dfUnit.id, directors: [director.id, board.id],
  })
  const previous = await load()
  assert.equal(previous.release, legacy.release)
  assert.ok(previous.snapshot.membros.some(row => row.id === legacy.publicMember))
  assert.deepEqual(previous.snapshot.diretoria.map(row => row.capa?.arquivo), [legacy.asset, legacy.asset])
  const portrait = await publicBytes(legacy.asset)
  assert.equal(hash(portrait), legacy.asset.split('/')[1].split('.')[0])

  await write(`membros/${member.id}`, df, { ativo: false }, true)
  await write(`diretoria/${board.id}`, geral, { ativo: false }, true)
  const withdrawMember = publication(selected('membros', member))
  const withdrawBoard = publication(selected('diretoria', board))
  await expect(await request(withdrawMember, rj), 403)
  await expect(await request(withdrawBoard, df), 403)
  await enqueue(withdrawMember, df)
  await run()
  const afterMember = (await load()).snapshot
  assert.deepEqual(afterMember.membros, [])
  assert.deepEqual(afterMember.diretoria, previous.snapshot.diretoria)
  await enqueue(withdrawBoard, geral)
  await run()
  assert.deepEqual((await load()).snapshot.diretoria.map(row => row.id), [legacy.publicDirectors[0]])

  const restore = { ambiente: 'dev', acao: 'restaurar', release: legacy.release }
  await expect(await request(restore, df), 403)
  const restored = await enqueue(restore)
  await run()
  assert.deepEqual(await load(), { ...previous, release: restored.release })

  await enqueue({ ambiente: 'dev', acao: 'revogar', alvo: legacy.publicMember })
  await run()
  assert.deepEqual((await load()).snapshot.membros, [])
  assert.deepEqual((await load()).snapshot.diretoria, previous.snapshot.diretoria)
  await enqueue({ ambiente: 'dev', acao: 'revogar', alvo: legacy.asset })
  await run()
  assert.deepEqual((await load()).snapshot.diretoria, [])
  await expect(await fetch(demo + '/' + legacy.asset), 404)
  await expect(await fetch(demo + '/' + fileKey(restored.release, 'diretoria')), 404)
  const safe = await metadata()
  const rejected = await enqueue(restore)
  await run('falhou')
  assert.equal((await storedJob(rejected)).erro, 'restauracao_indisponivel')
  await assertReleasePreserved(safe)
})

test('revogação por utilização bloqueia ativação e rollback sem retirar arquivo compartilhado', async () => {
  const unit = await write('regionais', geral, { nome: 'Sede para autorização por uso', tipo: 'regional', slug: 'pub-revogacao-uso' })
  const uploader = (await operator()).session
  const pixels = await sharp({ create: { width: 30, height: 24, channels: 3, background: '#1f839c' } }).png().toBuffer()
  const image = await asset(uploader, 'imagem', pixels, unit.id)
  await expect(await api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: 'Capa de teste da revogação' }), 200)
  await write(`regionais/${unit.id}`, geral, { sobre: 'Sede para a revogação', capaMidia: image.id }, true)
  const companion = await write('eventos', geral, { regional: unit.id, capaMidia: image.id })
  const { utilizacoes: uses } = await json<{ utilizacoes: { id: string; entidade: string; registro: number; estado: string }[] }>(
    await api(`midias/${image.uuid}/utilizacoes`, geral), 200)
  const coverUse = uses.find(use => use.entidade === 'regionais' && use.registro === unit.id)!
  const eventUse = uses.find(use => use.entidade === 'eventos' && use.registro === companion.id)!
  assert.ok(coverUse && eventUse)
  assert.notEqual(coverUse.id, eventUse.id)
  assert.equal(coverUse.estado, 'pendente')
  const grant = () => api(`midias/${image.uuid}/utilizacoes/${eventUse.id}/autorizar`, geral, 'POST', { finalidade: 'site_institucional' })
  await expect(await grant(), 201)
  const otherUnit = await write('regionais', geral, { nome: 'Sede com uso independente', tipo: 'regional', slug: 'pub-contexto-independente' })
  const otherImage = await asset(uploader, 'imagem', pixels, otherUnit.id)
  await expect(await api(`midias/${otherImage.uuid}/publicar`, geral, 'POST', { alt: 'Capa da segunda sede' }), 200)
  await write(`regionais/${otherUnit.id}`, geral, { sobre: 'Sede que compartilha a chave', capaMidia: otherImage.id }, true)
  await enqueue(publication(selected('sedes', unit), selected('sedes', otherUnit)))
  await run()
  const previous = await metadata()
  const publicKey = (await load()).snapshot.sedes.find(row => row.id === stableID('sedes', unit.id))!.capa!.arquivo
  await enqueue(publication(selected('sedes', unit)))
  await run()
  const safe = await metadata()
  const pending = await enqueue(publication(selected('sedes', unit)))
  const inherited = await enqueue(publication(selected('sedes', otherUnit)))
  const revocation = { ambiente: 'dev', acao: 'revogar_midia', alcance: 'utilizacao', midia: image.uuid,
    uso: coverUse.id, motivo: 'Retirada de autorização contextual de teste' }
  await expect(await request(revocation, df), 403)
  let job: Enqueued | undefined
  const outcome = await publishOnce(payload, 'dev', { beforeActivate: async () => { job = await enqueue(revocation) } })
  assert.ok(job)
  assert.equal(outcome?.status, 'falhou')
  assert.equal((await enqueue(revocation)).id, job.id)
  assert.equal((await storedJob(pending)).erro, 'autorizacao_midia_revogada')
  await assertReleasePreserved(safe)
  await run('falhou')
  assert.equal((await storedJob(inherited)).erro, 'conteudo_revogado')
  await expect(await fetch(demo + '/' + fileKey(inherited.release, 'sedes')), 404)
  await assertReleasePreserved(safe)
  await run()
  assert.equal((await storedJob(job)).estado, 'publicado')
  assert.equal((await json<{ efeitoPublico: string }>(await api(`publicacoes/${job.id}/revogacao-midia`, geral), 200)).efeitoPublico,
    'retirada_contextual_v1')
  const contextual = await load()
  assert.equal(contextual.snapshot.sedes.find(row => row.id === stableID('sedes', unit.id))?.capa, undefined)
  assert.equal((await load()).snapshot.sedes.find(row => row.id === stableID('sedes', otherUnit.id))?.capa?.arquivo, publicKey)
  assert.ok(!((await metadata()).value.revogados.includes(publicKey)))
  await expect(await fetch(demo + '/' + publicKey), 200)
  await expect(await fetch(demo + '/' + fileKey(previous.value.ativa.id, 'sedes')), 404)
  await expect(await request(publication(selected('sedes', unit)), geral), 409)
  await write(`regionais/${unit.id}`, geral, { capaMidia: null }, true)
  await write(`regionais/${unit.id}`, geral, { capaMidia: image.id }, true)
  await expect(await request(publication(selected('sedes', unit)), geral), 409)
  const rollback = await enqueue({ ambiente: 'dev', acao: 'restaurar', release: previous.value.ativa.id })
  await run('falhou')
  assert.equal((await storedJob(rollback)).erro, 'restauracao_indisponivel')
  const { utilizacoes: updated } = await json<{ utilizacoes: typeof uses }>(await api(`midias/${image.uuid}/utilizacoes`, geral), 200)
  assert.equal(updated.find(use => use.id === coverUse.id)?.estado, 'revogada')
  assert.equal(updated.find(use => use.id === eventUse.id)?.estado, 'vigente')

  const global = await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: image.uuid,
    motivo: 'Impedimento global de teste' })
  await expect(await grant(), 409)
  await run()
  assert.equal((await json<{ efeitoPublico: string }>(await api(`publicacoes/${global.id}/revogacao-midia`, geral), 200)).efeitoPublico,
    'pendente_contrato_v1')
  await expect(await fetch(demo + '/' + publicKey), 200)
  await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: otherImage.uuid,
    motivo: 'Impedimento global da segunda sede' })
  await run()
  await expect(await fetch(demo + '/' + publicKey), 404)
  assert.ok((await load()).snapshot.sedes.some(row => row.id === stableID('sedes', unit.id) && !row.capa))

  const pool = mediaPool(payload)
  const readVersion = async () => (await pool.query('SELECT versao_atual FROM midias WHERE id=$1', [image.id])).rows[0].versao_atual
  const originalVersion = await readVersion()
  await expect(await api(`midias/${image.uuid}/retirar-aprovacao`, geral, 'POST'), 200)
  await pool.query("UPDATE midias SET fase='pendente' WHERE id=$1", [image.id])
  await workOnce(payload)
  assert.notEqual(await readVersion(), originalVersion)
  await expect(await api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: 'Imagem em nova versão' }), 409)
})

test('revogação de versão alcança o pôster fixado e a revogação global preserva chave de outro ativo', async () => {
  const pool = mediaPool(payload)
  const { rows: [coverVersion] } = await pool.query('SELECT versao_atual FROM midias WHERE id=$1', [cover.id])
  const { rows: [videoUse] } = await pool.query(`
    SELECT id FROM midias_uso_atual WHERE entidade='eventos' AND registro=$1 AND contexto='video'
  `, [event.id])
  const member = await write('membros', df, { titulo: 'Membro com foto versionada', patente: 2, ordem: 0, fotoMidia: cover.id })
  const meeting = await write('agenda', df, { titulo: 'Agenda com foto versionada', categoria: 1, organizador: 'Organizador',
    situacao: 'confirmado', periodo: { inicio: { ano: 2026 } }, _status: 'published', capaMidia: cover.id })
  const eventForPoster = await write('eventos', df, { titulo: 'Evento com pôster versionado', categoria: 1,
    periodo: { inicio: { ano: 2026 } }, descricao: 'Evento de teste', capaMidia: dfCover.id, videoMidia: video.id })
  const videoGrant = () => api(`midias/${video.uuid}/utilizacoes/${videoUse.id}/autorizar`, df, 'POST', { finalidade: 'site_institucional' })
  await expect(await videoGrant(), 201)
  await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'versao', midia: cover.uuid,
    versao: coverVersion.versao_atual, motivo: 'Bloqueio da versão do pôster de teste' })
  await expect(await videoGrant(), 409)
  for (const selection of [selected('membros', member), selected('agenda', meeting), selected('eventos', eventForPoster)]) {
    const response = await expect(await request(publication(selection), df), 409)
    assert.match((await response.json()).errors[0].message, /revogação de segurança/)
  }
  await run()
  await expect(await api(`midias/${cover.uuid}/retirar-aprovacao`, geral, 'POST'), 200)
  await pool.query("UPDATE midias SET fase='pendente' WHERE id=$1", [cover.id])
  await workOnce(payload)
  await expect(await api(`midias/${cover.uuid}/publicar`, df, 'POST', { alt: 'Pôster em nova versão' }), 200)
  await expect(await videoGrant(), 403)

  const first = await write('regionais', geral, { nome: 'Sede de teste A', tipo: 'regional', slug: 'pub-objeto-compartilhado-a' })
  const second = await write('regionais', geral, { nome: 'Sede de teste B', tipo: 'regional', slug: 'pub-objeto-compartilhado-b' })
  const third = await write('regionais', geral, { nome: 'Sede de teste C', tipo: 'regional', slug: 'pub-objeto-compartilhado-c' })
  const uploader = (await operator()).session
  const sameBytes = await sharp({ create: { width: 30, height: 24, channels: 3, background: '#62dcb1' } }).png().toBuffer()
  const a = await asset(uploader, 'imagem', sameBytes, first.id)
  const b = await asset(uploader, 'imagem', sameBytes, second.id)
  const c = await asset(uploader, 'imagem', sameBytes, third.id)
  for (const [unit, image] of [[first,a],[second,b],[third,c]] as const) {
    await expect(await api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: 'Imagem de teste compartilhada' }), 200)
    await write(`regionais/${unit.id}`, geral, { sobre: 'Página de teste', capaMidia: image.id }, true)
  }
  await enqueue(publication(selected('sedes', first), selected('sedes', second), selected('sedes', third)))
  await run()
  const shared = (await load()).snapshot.sedes.filter(row => [first,second].some(unit => row.id === stableID('sedes', unit.id)))
  assert.equal(shared.length, 2)
  assert.equal(shared[0].capa!.arquivo, shared[1].capa!.arquivo)
  const job = await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: a.uuid,
    motivo: 'Bloqueio de um ativo com bytes iguais ao de outra sede' })
  await run()
  assert.equal((await json<{ efeitoPublico: string }>(await api(`publicacoes/${job.id}/revogacao-midia`, geral), 200)).efeitoPublico,
    'parcial_v1')
  const sharedKey = shared[1].capa!.arquivo
  await expect(await fetch(demo + '/' + sharedKey), 200)
  assert.ok((await load()).snapshot.sedes.some(row => row.id === stableID('sedes', first.id) && !row.capa))
  await expect(await request(publication(selected('sedes', first)), geral), 409)
  await enqueue(publication(selected('sedes', second)))
  await run()
  await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: b.uuid,
    motivo: 'Segunda revogação do mesmo arquivo' })
  await run()
  await expect(await fetch(demo + '/' + sharedKey), 200)
  assert.ok((await load()).snapshot.sedes.some(row => row.id === stableID('sedes', third.id) && row.capa?.arquivo === sharedKey))
  const finalRevocation = await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: c.uuid,
    motivo: 'Revogação do último titular autorizado' })
  await run()
  assert.equal((await json<{ efeitoPublico: string }>(await api(`publicacoes/${finalRevocation.id}/revogacao-midia`, geral), 200)).efeitoPublico,
    'bloqueio_gateway_v1')
  assert.ok((await metadata()).value.revogados.includes(sharedKey))
  await expect(await fetch(demo + '/' + sharedKey), 404)
})

test('revogações de duas versões preservam e depois bloqueiam a mesma chave', async () => {
  const unit = await write('regionais', geral, { nome: 'Sede das versões', tipo: 'regional', slug: 'sede-versoes-cumulativas' })
  const uploader = (await operator()).session
  const pixels = await sharp({ create: { width: 36, height: 24, channels: 3, background: '#36a2e9' } }).png().toBuffer()
  const image = await asset(uploader, 'imagem', pixels, unit.id)
  const approve = () => api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: 'Capa com versões de teste' })
  await expect(await approve(), 200)
  await write(`regionais/${unit.id}`, geral, { sobre: 'Sede de teste', capaMidia: image.id }, true)
  await enqueue(publication(selected('sedes', unit)))
  await run()
  const publicKey = (await load()).snapshot.sedes.find(row => row.id === stableID('sedes', unit.id))!.capa!.arquivo
  const pool = mediaPool(payload)
  const version = async () => (await pool.query('SELECT versao_atual FROM midias WHERE id=$1', [image.id])).rows[0].versao_atual
  const first = await version()
  await expect(await api(`midias/${image.uuid}/retirar-aprovacao`, geral, 'POST'), 200)
  await pool.query("UPDATE midias SET fase='pendente' WHERE id=$1", [image.id])
  await workOnce(payload)
  await expect(await approve(), 200)
  const second = await version()
  assert.notEqual(second, first)
  await enqueue(publication(selected('sedes', unit)))
  await run()
  const revocation = { ambiente: 'dev', acao: 'revogar_midia', alcance: 'versao', midia: image.uuid,
    motivo: 'Revogação cumulativa por versão' }
  await enqueue({ ...revocation, versao: first })
  await run()
  await expect(await fetch(demo + '/' + publicKey), 200)

  const safe = await metadata()
  const inherited = await enqueue(publication(selected('sedes', rjUnit)))
  let job: Enqueued | undefined
  const result = await publishOnce(payload, 'dev', { beforeActivate: async () => {
    // O artefato candidato já foi preparado, mas o manifesto ainda aponta para a release anterior.
    assert.ok((await currentStore.read('releases', fileKey(inherited.release, 'sedes'))).bytes.includes(publicKey))
    job = await enqueue({ ...revocation, versao: second })
  } })
  assert.ok(job)
  assert.equal(result?.status, 'falhou')
  assert.equal((await storedJob(inherited)).erro, 'conteudo_revogado')
  await assertReleasePreserved(safe)
  await expect(await fetch(demo + '/' + fileKey(inherited.release, 'sedes')), 404)
  await run()
  assert.equal((await metadata()).value.ativa.id, job.release)
  await expect(await fetch(demo + '/' + publicKey), 404)
})

test('outro Geral retoma revogação registrada após desativação e avanço da release', async () => {
  const unit = await write('regionais', geral, { nome: 'Sede de retomada', tipo: 'regional', slug: 'sede-retomada' })
  const uploader = (await operator()).session
  const pixels = await sharp({ create: { width: 35, height: 22, channels: 3, background: '#91cbd0' } }).png().toBuffer()
  const image = await asset(uploader, 'imagem', pixels, unit.id)
  await expect(await api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: 'Foto para retomada' }), 200)
  await write(`regionais/${unit.id}`, geral, { sobre: 'Unidade de retomada', capaMidia: image.id }, true)
  await enqueue(publication(selected('sedes', unit)))
  await run()
  const safe = await metadata()
  const initial = await load()
  const key = initial.snapshot.sedes.find(row => row.id === stableID('sedes', unit.id))!.capa!.arquivo
  const author = await operator()
  const resume = await operator()
  const job = await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: image.uuid,
    motivo: 'Revogação já registrada antes da desativação' }, author.session)
  await write(`users/${author.id}`, geral, { ativo: false }, true)
  await run('falhou')
  assert.equal((await storedJob(job)).erro, 'autorizacao_revogada')
  assert.equal((await json<{ segurancaPendente: boolean }>(await api(`publicacoes/${job.id}/revogacao-midia`, geral), 200)).segurancaPendente, true)
  await expect(await retry(job, df), 403)
  const inherited = await enqueue(publication(selected('sedes', rjUnit)))
  await run('falhou')
  assert.equal((await storedJob(inherited)).erro, 'conteudo_revogado')
  await assertReleasePreserved(safe)
  assert.equal((await metadata()).value.diario, safe.value.diario)
  assert.deepEqual(await load(), initial)

  const replacement = await asset(uploader, 'imagem', await sharp({ create: {
    width: 35, height: 22, channels: 3, background: '#aa7852',
  } }).png().toBuffer(), unit.id)
  await expect(await api(`midias/${replacement.uuid}/publicar`, geral, 'POST', { alt: 'Capa substituta' }), 200)
  await write(`regionais/${unit.id}`, geral, { capaMidia: replacement.id }, true)
  await enqueue(publication(selected('sedes', unit)))
  await run()
  const advanced = await load()
  const replacementKey = advanced.snapshot.sedes.find(row => row.id === stableID('sedes', unit.id))!.capa!.arquivo
  assert.notEqual(replacementKey, key)
  assert.ok(!advanced.snapshot.sedes.some(row => row.capa?.arquivo === key))
  assert.equal((await metadata()).value.diario, safe.value.diario)
  assert.equal((await json<{ segurancaPendente: boolean }>(await api(`publicacoes/${job.id}/revogacao-midia`, geral), 200)).segurancaPendente, true)
  const [first, repeated] = await Promise.all(Array.from({ length: 2 }, async () =>
    json<Enqueued>(await retry(job, resume.session), 202)))
  assert.deepEqual(first, repeated)
  assert.notEqual(first.id, job.id)
  const { rows } = await mediaPool(payload).query(`
    SELECT j.operador,t.responsavel,t.operacao FROM midias_retomadas t
    JOIN publicacoes j ON j.id=t.execucao WHERE t.anterior=$1
  `, [job.id])
  assert.deepEqual(rows, [{ operador: String(author.id), responsavel: resume.id, operacao: job.release }])
  await run()
  const applied = await json<{ execucao: number; segurancaPendente: boolean; efeitoPublico: string }>(
    await api(`publicacoes/${job.id}/revogacao-midia`, geral), 200)
  assert.equal(applied.execucao, first.id)
  assert.equal(applied.segurancaPendente, false)
  assert.equal(applied.efeitoPublico, 'bloqueio_gateway_v1')
  await expect(await fetch(demo + '/' + key), 404)
  await expect(await fetch(demo + '/' + replacementKey), 200)
  await expect(await fetch(demo + '/' + fileKey(safe.value.ativa.id, 'sedes')), 404)
  const vault = new RecoveryStorage('dev')
  try {
    const journal = await readRevocations(vault, (await metadata()).value)
    const entries = [...journal.values()].filter(entry => entry.versao === 3 && entry.dominio === job.release)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].operacao, first.release)
  } finally {
    vault.close()
  }
})

test('ativo sem chaves identificadas não impede rollback de mídias de outra unidade', async () => {
  await enqueue(publication(selected('sedes', rjUnit)))
  await run()
  const before = await metadata()
  const unit = await write('regionais', geral, { nome: 'Sede sem chave pública', tipo: 'regional', slug: 'sede-sem-chave' })
  const uploader = (await operator()).session
  const media = await json<Asset>(await api('midias/reserva', uploader, 'POST', {
    arquivo: 'reserva-sem-versao.png', tipo: 'imagem', tamanho: 100, regional: unit.id,
  }), 201)
  await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: media.uuid,
    motivo: 'Impedimento de ativo ainda sem versão' })
  await run()
  await enqueue({ ambiente: 'dev', acao: 'restaurar', release: before.value.ativa.id })
  await run()
  assert.ok((await load()).snapshot.sedes.some(row => row.id === stableID('sedes', rjUnit.id) && row.capa))
})

test('origem legada inconclusiva impede retirada e rollback atingido e preserva outra release', async () => {
  const safe = await metadata()
  const unit = await write('regionais', geral, { nome: 'Sede com origem inconclusiva', tipo: 'regional', slug: 'sede-origem-legada' })
  const uploader = (await operator()).session
  const pixels = await sharp({ create: { width: 31, height: 28, channels: 3, background: '#d20f61' } }).png().toBuffer()
  const image = await asset(uploader, 'imagem', pixels, unit.id)
  await expect(await api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: 'Capa de teste sem origem no acervo' }), 200)
  await write(`regionais/${unit.id}`, geral, { sobre: 'Origem ambígua', capaMidia: image.id }, true)
  await enqueue(publication(selected('sedes', unit)))
  await run()
  const key = (await load()).snapshot.sedes.find(row => row.id === stableID('sedes', unit.id))!.capa!.arquivo
  const savedEvent = await write('eventos', geral, { titulo: 'Evento legado para origem inconclusiva', regional: unit.id })
  const publicID = stableID('eventos', savedEvent.id)
  const old = await seedLegacyRelease(payload, currentStore, [{ colecao: 'eventos', id: publicID, sourceId: savedEvent.id,
    dado: { id: publicID, regional: stableID('sedes', unit.id), titulo: 'Evento legado', capa: { arquivo: key, alt: 'Capa legada' } } }])
  const legacy = await metadata()
  const inherited = await enqueue(publication(selected('sedes', rjUnit)))
  const job = await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: image.uuid,
    motivo: 'Origem legada sem vínculo comprovado' })
  await run('falhou')
  assert.equal((await storedJob(inherited)).erro, 'origem_revogacao_inconclusiva')
  await assertReleasePreserved(legacy)
  assert.equal((await metadata()).value.diario, legacy.value.diario)
  await run()
  const state = await json<{ efeitoPublico: string; origemInconclusiva: boolean; chavesBloqueadas: number }>(
    await api(`publicacoes/${job.id}/revogacao-midia`, geral), 200)
  assert.equal(state.efeitoPublico, 'parcial_v1')
  assert.equal(state.origemInconclusiva, true)
  assert.equal(state.chavesBloqueadas, 0)
  await expect(await fetch(demo + '/' + key), 200)
  const rollback = await enqueue({ ambiente: 'dev', acao: 'restaurar', release: old })
  await run('falhou')
  assert.equal((await storedJob(rollback)).erro, 'origem_revogacao_inconclusiva')
  await enqueue({ ambiente: 'dev', acao: 'restaurar', release: safe.value.ativa.id })
  await run()
})

test('Diretoria e Filantropia recusam ativo revogado e aceitam o rascunho', async () => {
  const uploader = (await operator()).session
  const pixels = await sharp({ create: { width: 33, height: 26, channels: 3, background: '#703a17' } }).png().toBuffer()
  const image = await asset(uploader, 'imagem', pixels)
  await expect(await api(`midias/${image.uuid}/publicar`, geral, 'POST', { alt: 'Imagem nacional de teste' }), 200)
  const board = await write('diretoria', geral, { nomePublico: 'Diretoria para revogação', cargo: 'Cargo', ordem: 0, capaMidia: image.id })
  const charity = await write('filantropia', geral, { titulo: 'Filantropia de teste', cidade: 'Brasília', estado: 'DF',
    descricao: 'Descrição fictícia', apresentacao: 'historica', periodo: { inicio: { ano: 2026 } }, galeria: [{ midia: image.id }] })
  const [{ id }] = charity.galeria as { id: string }[]
  await write(`filantropia/${charity.id}`, geral, { galeria: [{ id, midia: image.id, divulgacao: {
    situacao: 'autorizada', finalidade: 'site_institucional', verificar: true, evidencia: 'evidencia_teste',
  } }] }, true, charity.revisaoGaleria)
  await expect(await api(`filantropia/${charity.id}/validar-publicacao`, geral, 'POST'), 200)
  await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: image.uuid,
    motivo: 'Revogação nacional para validação transversal' })
  const boardIssue = await expect(await request(publication(selected('diretoria', board)), geral), 409)
  assert.match((await boardIssue.json()).errors[0].message, /revogação de segurança/)
  const charityIssue = await expect(await api(`filantropia/${charity.id}/validar-publicacao`, geral, 'POST'), 400)
  assert.match((await charityIssue.json()).errors[0].message, /revogação de segurança/)
  await write(`diretoria/${board.id}`, geral, { nomePublico: 'Diretoria em revisão' }, true)
  await write(`filantropia/${charity.id}`, geral, { descricao: 'Rascunho de revisão' }, true)
  await run()
})

test('linhagem nacional segue revogações de versão e ativo, com isolamento por utilização e deduplicação', async () => {
  const unit = await write('regionais', geral, { nome: 'Sede para linhagem de teste', tipo: 'regional', slug: 'pub-linhagem' })
  const pixels = await sharp({ create: { width: 37, height: 28, channels: 3, background: 'gold' } }).png().toBuffer()
  const [source, same] = [
    await asset(geral, 'imagem', pixels, unit.id),
    await asset(geral, 'imagem', pixels, unit.id),
  ]
  const pool = mediaPool(payload)
  const a = await mediaIdentity(pool, source.otimizado)
  const b = await mediaIdentity(pool, same.otimizado)
  assert.ok(a && b && a.id === b.id)
  const member = await write('membros', geral, { titulo: 'Origem regional fictícia', regional: unit.id, patente: 2, ordem: 0, fotoMidia: source.id })
  const reuse = () => api(`midias/${source.uuid}/reaproveitar-diretoria`, geral, 'POST', { membro: member.id })
  const national = await json<{ id: number }>(await reuse(), 201)
  const states = async () => (await pool.query<{ id: number; blocked: boolean }>(`
    SELECT id,public.poc_uso_midia_impedido(NULL,uuid::uuid,versao_atual,NULL,NULL,NULL,NULL,NULL,NULL) AS blocked
    FROM midias WHERE id=ANY($1::integer[]) ORDER BY id
  `, [[source.id,same.id,national.id]])).rows
  const { rows: [use] } = await pool.query<{ id: string }>(
    "SELECT id FROM midias_uso_atual WHERE entidade='membros' AND registro=$1", [member.id])
  assert.ok(use)
  await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'utilizacao', midia: source.uuid,
    uso: use.id, motivo: 'Revogação contextual de teste' })
  await run()
  assert.deepEqual((await states()).map(row => row.blocked), [false,false,false])
  const { rows: [version] } = await pool.query<{ id: string }>('SELECT id FROM midias_vigentes WHERE midia_id=$1', [source.id])
  await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'versao', midia: source.uuid,
    versao: version.id, motivo: 'Revogação de versão de origem' })
  assert.deepEqual((await states()).map(row => row.blocked), [true,false,true])
  await expect(await reuse(), 409)
  await run()
  const { rows: [target] } = await pool.query<{ uuid: string }>('SELECT uuid FROM midias WHERE id=$1', [national.id])
  await expect(await api(`midias/${target.uuid}/arquivar`, geral, 'POST'), 200)
  await expect(await api(`midias/${target.uuid}/desarquivar`, geral, 'POST'), 200)
  await expect(await api(`midias/${target.uuid}/publicar`, geral, 'POST', { alt: 'Tentativa após revogação' }), 409)
  await expect(await api(`midias/${same.uuid}/publicar`, geral, 'POST', { alt: 'Foto de ativo independente' }), 200)

  await pool.query("UPDATE midias SET fase='pendente' WHERE id=$1", [source.id])
  await workOnce(payload)
  const later = await json<{ id: number }>(await reuse(), 201)
  const { rows: [nextNational] } = await pool.query<{ uuid: string }>('SELECT uuid FROM midias WHERE id=$1', [later.id])
  await enqueue({ ambiente: 'dev', acao: 'revogar_midia', alcance: 'ativo', midia: source.uuid,
    motivo: 'Revogação global da origem' })
  await expect(await api(`midias/${nextNational.uuid}/publicar`, geral, 'POST', { alt: 'Fotografia de origem revogada' }), 409)
  await expect(await reuse(), 409)
  await run()
  assert.deepEqual((await states()).map(row => row.blocked), [true,false,true])
})

test('Consumidor independente mantém leitura durante queda administrativa e rejeita manifestos inválidos', async () => {
  await stop(server)
  await assert.rejects(fetch(admin + '/healthz'))
  const current = await metadata()
  const html = await publicBytes('')
  assert.match(html.toString(), /Unidade nacional fictícia/)
  for (const invalid of [Buffer.from('{'), jsonBytes({ ...current.value, versao: 99 })]) {
    const raw = await currentStore.read('releases', 'manifest.json')
    assert.ok(raw.etag)
    await currentStore.activate(invalid, raw.etag)
    await expect(await fetch(demo + '/'), 503)
    const broken = await currentStore.read('releases', 'manifest.json')
    assert.ok(broken.etag)
    await currentStore.activate(jsonBytes(current.value), broken.etag)
  }
  assert.deepEqual(await publicBytes(''), html)
})
