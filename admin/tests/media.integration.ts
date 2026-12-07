import { fixtureMediaFile } from './media-fixture.ts'
import { fetchMediaObject, mediaIdentity } from '../src/media/objects.ts'
import { connectFixture } from './fixture-db.ts'
import { assertDisposableDatabase } from '../src/experimental.ts'
import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { createLocalReq, getPayload, type Payload } from 'payload'
import sharp from 'sharp'
import config from '../src/payload.config.ts'
import { mediaPool, MiB, originalKey, limits } from '../src/media/model.ts'
import { closeStorage, fetchObject, storage, storeFile } from '../src/media/storage.ts'
import { confirmVersion, workerAudit, type MediaFiles } from '../src/media/versions.ts'
import { securityProof } from '../src/security/database-proof.ts'
import { workOnce } from '../src/media/worker.ts'
import { markUpload } from '../src/media/quotas.ts'
import { DeleteObjectCommand, HeadObjectCommand, PutBucketVersioningCommand, type PutObjectCommandInput } from '@aws-sdk/client-s3'

type Doc = { id: number; [field: string]: unknown }
type Session = { token: string }
type Stored = {
  uuid: string; id: number; fase: string; origem: string; otimizado: string; miniatura: string; poster: string
  largura: number | string; altura: number | string; publicado: boolean; tentativa: string | number
  alt: string | null; digest: string; posterior: string | null; versao_atual: string | null; geracao_divulgacao: string; operador_processamento: number
}

const exec = promisify(execFile)
const suffix = randomBytes(4).toString('hex')
const password = randomBytes(24).toString('hex')
assert.ok(process.env.POC_ADMIN_EMAIL && process.env.POC_ADMIN_PASSWORD)

let payload: Payload
let dir: string
let server: ChildProcess | undefined
let base: string
let geral: Session
let df: Session
let df2: Session
let rj: Session
let dfUnit: Doc
let rjUnit: Doc
let jpeg: Buffer
let png: Buffer
let image: Stored
let replacement: Stored
let foreign: Stored
let approvedPoster: Stored
let video: Stored
let footage: Buffer

async function api(path: string, session?: Session, method = 'GET', data?: object | Buffer, extra: HeadersInit = {}) {
  const headers = new Headers(extra)
  if (session) headers.set('Authorization', `JWT ${session.token}`)
  if (data) headers.set('Content-Type', Buffer.isBuffer(data) ? 'application/octet-stream' : 'application/json')
  return fetch(base + '/api/' + path, {
    method, headers, body: Buffer.isBuffer(data) ? new Uint8Array(data) : data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
}

async function status(response: Response, expected: number[]) {
  if (!expected.includes(response.status)) {
    const error = (await response.json().catch(() => null))?.errors?.[0]?.message
    assert.fail(`${response.status} em ${new URL(response.url).pathname}. Esperado ${expected.join(',')}. ${error ?? ''}`)
  }
  return response
}

async function json<T>(response: Response, expected = 200) {
  return (await status(response, [expected])).json() as Promise<T>
}

async function login(email: string, pass = password) {
  return json<Session>(await api('users/login', undefined, 'POST', { email, password: pass }))
}

async function write(path: string, session: Session, data: object, draft = false) {
  return (await json<{ doc: Doc }>(await api(path, session, draft ? 'PATCH' : 'POST', data), draft ? 200 : 201)).doc
}

async function reserve(session: Session, arquivo: string, tamanho: number, tipo = 'imagem') {
  return json<Stored>(await api('midias/reserva', session, 'POST', { arquivo, tipo, tamanho }), 201)
}

async function upload(session: Session, asset: Stored, contents: Buffer) {
  await status(await api(`midias/${asset.uuid}/envio`, session, 'PUT', contents), [202])
  return asset
}

async function persisted(asset: Stored) {
  const { rows: [row] } = await mediaPool(payload).query<Stored>('SELECT * FROM midias WHERE id = $1', [asset.id])
  assert.ok(row)
  return row
}

async function worker(env: Partial<NodeJS.ProcessEnv> = {}) {
  const result = await exec(process.execPath, ['scripts/media-worker.ts'], {
    env: { ...process.env, TMPDIR: dir, ...env }, timeout: 190_000,
  })
  const metrics = result.stdout.split('\n').filter(line => line.startsWith('{'))
  for (const line of metrics) console.info('MEDICAO', line)
  return metrics
}

async function ready(session: Session, filename: string, bytes: Buffer, tipo = 'imagem') {
  const asset = await upload(session, await reserve(session, filename, bytes.length, tipo), bytes)
  assert.equal((await persisted(asset)).fase, 'pendente')
  assert.equal((await worker()).length, 1)
  const row = await persisted(asset)
  assert.equal(row.fase, 'pronta')
  return row
}

const download = (asset: Stored, session?: Session, kind = 'otimizado', headers?: HeadersInit) =>
  api(`midias/${asset.uuid}/arquivo/${kind}`, session, 'GET', undefined, headers)

async function readAsset(asset: Stored, session: Session, kind = 'otimizado') {
  return Buffer.from(await (await status(await download(asset, session, kind), [200])).arrayBuffer())
}

const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex')

before(async () => {
  await assertDisposableDatabase()
  payload = await getPayload({ config })
  assert.equal((await payload.count({ collection: 'midias', overrideAccess: true })).totalDocs, 0, 'Prepare um banco de teste sem mídias.')
  dir = await mkdtemp(join(tmpdir(), 'ospapas-teste-midia-'))
  const bundle = join(dir, 'bundle')
  await cp('.next/standalone', bundle, { recursive: true })
  await cp('.next/static', join(bundle, '.next/static'), { recursive: true })
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address === 'object')
  const port = address.port
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  base = `http://127.0.0.1:${port}`
  const runtime: NodeJS.ProcessEnv = { ...process.env, TMPDIR: dir, NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1' }
  delete runtime.POC_ADMIN_EMAIL
  delete runtime.POC_ADMIN_PASSWORD
  delete runtime.POC_PREPARE_SCHEMA
  server = spawn(process.execPath, ['server.js'], { cwd: bundle, env: runtime, stdio: 'ignore' })
  for (let attempt = 0; ; attempt++) {
    assert.ok(attempt < 80 && server.exitCode === null, 'O servidor standalone não respondeu.')
    const response = await fetch(base + '/healthz').catch(() => undefined)
    if (response?.ok) {
      assert.deepEqual(await response.json(), { status: 'ok' })
      break
    }
    await delay(100)
  }

  geral = await login(process.env.POC_ADMIN_EMAIL!, process.env.POC_ADMIN_PASSWORD!)
  dfUnit = await write('regionais', geral, { nome: 'Brasília mídias fictícias', tipo: 'regional', slug: `df-midia-${suffix}` })
  rjUnit = await write('regionais', geral, { nome: 'Rio mídias fictícias', tipo: 'regional', slug: `rj-midia-${suffix}` })
  for (const [name, regional] of [['df', dfUnit.id], ['df2', dfUnit.id], ['rj', rjUnit.id]] as const) {
    await write('users', geral, { nome: 'Operador fictício', email: `${name}-m-${suffix}@example.invalid`, password, perfil: 'regional', regional })
  }
  df = await login(`df-m-${suffix}@example.invalid`)
  df2 = await login(`df2-m-${suffix}@example.invalid`)
  rj = await login(`rj-m-${suffix}@example.invalid`)
  jpeg = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: 'orange' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer()
  png = await sharp({ create: { width: 100, height: 80, channels: 4, background: 'transparent' } }).png().toBuffer()
})

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const stopped = once(server, 'exit')
    server.kill()
    await stopped
  }
  closeStorage()
  await payload?.destroy()
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('Reserva autenticada deriva ownership e protege metadados e envio', async () => {
  await status(await api('midias/reserva', undefined, 'POST', { arquivo: 'imagem.jpg', tipo: 'imagem', tamanho: jpeg.length }), [403])
  await status(await api('midias/reserva', df, 'POST', { arquivo: 'imagem.jpg', tipo: 'imagem', tamanho: jpeg.length, regional: rjUnit.id }), [403])
  await status(await api('midias/reserva', df, 'POST', { arquivo: 'imagem.jpg', tipo: 'imagem', tamanho: jpeg.length, origem: 'arbitrario' }), [403])
  const asset = await reserve(df, 'rotacao.jpg', jpeg.length)
  const metadata = await json<Doc>(await api(`midias/${asset.id}?depth=0`, df))
  assert.equal(metadata.regional, dfUnit.id)
  assert.equal(metadata.fase, 'reservada')
  await status(await api(`midias/${asset.uuid}/publicar`, df, 'POST', { alt: 'Descrição fictícia' }), [409])
  await status(await api(`midias/${asset.uuid}/envio`, df2, 'PUT', jpeg), [403])
  await status(await api(`midias/${asset.uuid}/envio`, rj, 'PUT', jpeg), [404])
  await status(await api(`midias/${asset.id}`, df, 'PATCH', { origem: 'outra', regional: rjUnit.id, fase: 'pronta' }), [403, 404])
  await assert.rejects(fetchObject(originalKey(asset.uuid)))
  assert.equal((await persisted(asset)).fase, 'reservada')
  await upload(df, asset, jpeg)
  image = await persisted(asset)
})

test('Upload de uso único, otimização JPEG orientada e idempotência', async () => {
  await status(await api(`midias/${image.uuid}/envio`, df, 'PUT', Buffer.alloc(jpeg.length, 2)), [409])
  const original = await fixtureMediaFile(mediaPool(payload), image.origem)
  assert.equal(hash(Buffer.from(await original.Body!.transformToByteArray())), hash(jpeg))
  const originalFile = join(dir, 'verifica-objeto.jpg')
  await writeFile(originalFile, jpeg)
  const identity = await mediaIdentity(mediaPool(payload), image.origem)
  assert.ok(identity && identity.chave !== image.origem)
  await assert.rejects(storeFile(identity.chave, originalFile, 'image/jpeg'))
  const batches = await Promise.all([worker(), worker()])
  assert.equal(batches.flat().length, 1)
  image = await persisted(image)
  assert.equal(image.fase, 'pronta')
  const optimized = await sharp(await readAsset(image, df)).metadata()
  const thumb = await sharp(await readAsset(image, df, 'miniatura')).metadata()
  assert.equal(optimized.format, 'webp')
  assert.deepEqual([optimized.width, optimized.height, optimized.orientation, optimized.exif], [1280, 1920, undefined, undefined])
  assert.deepEqual([thumb.width, thumb.height], [213, 320])
  assert.equal((await worker()).length, 0)
  assert.deepEqual(await persisted(image), image)
})

test('Mídia e miniatura privadas exigem autenticação e escopo mesmo em rascunho', async () => {
  for (const kind of ['otimizado', 'miniatura']) {
    await status(await download(image, undefined, kind), [403])
    await status(await download(image, rj, kind), [404])
    assert.ok((await readAsset(image, df2, kind)).length > 0)
    assert.ok((await readAsset(image, geral, kind)).length > 0)
  }
  await status(await api(`midias/${image.id}?depth=2`, rj), [403, 404])
  const headers = new Headers({ Authorization: `JWT ${rj.token}` })
  const { user } = await payload.auth({ headers })
  assert.ok(user)
  const req = await createLocalReq({ user, req: { headers } }, payload)
  await assert.rejects(payload.findByID({ collection: 'midias', id: image.id, req, depth: 2, overrideAccess: false }))
  await assert.rejects(payload.update({
    collection: 'midias', id: image.id, req, overrideAccess: false, data: { origem: 'arbitraria' },
  }))
  await status(await api(`midias/${image.id}`, rj, 'DELETE'), [403, 404])
  await status(await api(`midias/${image.uuid}/publicar`, df, 'POST', { alt: '  ' }), [400])
  assert.equal((await persisted(image)).publicado, false)
  const response = await status(await download(image, df), [200])
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  await response.body?.cancel()
})

test('Limites de tamanho e tipos incompatíveis são rejeitados sem gravar objeto', async () => {
  for (const [tipo, tamanho] of [['imagem', limits.imagem + 1], ['video', limits.video + 1]] as const) {
    await status(await api('midias/reserva', df2, 'POST', { tipo, arquivo: 'grande.bin', tamanho }), [413])
  }
  const asset = await reserve(df2, 'invalida.jpg', 64)
  await status(await api(`midias/${asset.uuid}/envio`, df2, 'PUT', Buffer.alloc(65)), [413])
  assert.equal((await persisted(asset)).fase, 'reservada')
  await status(await api(`midias/${asset.uuid}/envio`, df2, 'PUT', Buffer.alloc(64)), [415])
  assert.equal((await persisted(asset)).fase, 'falhou')
  await assert.rejects(fetchObject(originalKey(asset.uuid)))
})

test('Limite de decodificação impede imagem de 36 MP e prévias permanecem fechadas', async () => {
  const pixels = await sharp({ create: { width: 6000, height: 6000, channels: 3, background: 'blue' } }).png().toBuffer()
  const asset = await upload(df2, await reserve(df2, 'mega.png', pixels.length), pixels)
  assert.equal((await worker()).length, 0)
  const row = await persisted(asset)
  assert.equal(row.fase, 'falhou')
  assert.equal(row.otimizado, null)
  await status(await download(row, df2), [404])
  const input = await fixtureMediaFile(mediaPool(payload), row.origem)
  assert.equal(input.ContentLength, pixels.length)
  await input.Body?.transformToByteArray()
})

test('PNG transparente mantém alfa, proporção e dimensões sem ampliar', async () => {
  replacement = await ready(df, 'transparente.png', png)
  foreign = await ready(rj, 'outra-regional.png', png)
  const meta = await sharp(await readAsset(replacement, df)).metadata()
  assert.deepEqual([meta.width, meta.height, meta.hasAlpha], [100, 80, true])
})

test('Vídeo MOV sintético é convertido e pós-validado como H.264/AAC para reprodução progressiva', async () => {
  const movie = join(dir, 'amostra.mov')
  await exec('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '4', '-threads', '2', '-c:v', 'mpeg4', '-q:v', '3',
    '-c:a', 'pcm_s16le', movie,
  ])
  footage = await readFile(movie)
  video = await ready(df, 'amostra.mov', footage, 'video')
  const bytes = await readAsset(video, df)
  const file = join(dir, 'verifica.mp4')
  await writeFile(file, bytes)
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file])
  const streams = JSON.parse(stdout).streams
  assert.deepEqual(streams.map((stream: { codec_name: string }) => stream.codec_name), ['h264', 'aac'])
  assert.deepEqual([streams[0].width, streams[0].height], [1920, 1080])
  assert.ok(bytes.indexOf('moov') >= 0 && bytes.indexOf('moov') < bytes.indexOf('mdat'))
  const ranged = await status(await download(video, df, 'otimizado', { range: 'bytes=0-31' }), [206])
  assert.equal((await ranged.arrayBuffer()).byteLength, 32)
  const poster = await sharp(await readAsset(video, df, 'poster')).metadata()
  assert.deepEqual([poster.width, poster.height], [640, 360])
})

test('MP4 compatível é remultiplexado sem recodificar o fluxo de vídeo', async () => {
  const source = await readAsset(video, df)
  const asset = await upload(df2, await reserve(df2, 'compativel.mp4', source.length, 'video'), source)
  const measures = await worker()
  assert.equal(JSON.parse(measures[0]).modo, 'remux')
  assert.equal((await persisted(asset)).fase, 'pronta')
  assert.equal(Number((await persisted(asset)).largura), 1920)
  await status(await api(`midias/${asset.uuid}/publicar`, df2, 'POST', {}), [200])
})

test('Seleção de instante troca apenas o pôster; imagem personalizada respeita titularidade', async () => {
  const first = await readAsset(video, df, 'poster')
  const initial = video.versao_atual
  const firstKey = video.poster
  const immutable = video.otimizado
  await status(await api(`midias/${video.uuid}/poster`, df, 'POST', { segundo: 2 }), [202])
  assert.equal((await worker()).length, 1)
  video = await persisted(video)
  assert.equal(video.otimizado, immutable)
  const pool = mediaPool(payload)
  const { rows: [history] } = await pool.query(`SELECT sequencia, anterior,
    arquivos->'otimizado'->>'chave' AS derivado FROM midias_versoes WHERE id=$1`, [video.versao_atual])
  assert.deepEqual(history, { sequencia: 2, anterior: initial, derivado: immutable })
  assert.ok((await fixtureMediaFile(mediaPool(payload), firstKey)).Body)
  assert.notEqual(video.versao_atual, initial)
  assert.notEqual(hash(await readAsset(video, df, 'poster')), hash(first))
  await status(await api(`midias/${video.uuid}/poster`, df, 'POST', { imagem: foreign.id }), [403])
  assert.deepEqual(await persisted(video), video)
  await status(await api(`midias/${video.uuid}/poster`, df, 'POST', { imagem: replacement.id }), [200])
  const customized = await persisted(video)
  const { rows: [pinned] } = await pool.query('SELECT poster_versao_id, sequencia FROM midias_versoes WHERE id=$1', [customized.versao_atual])
  assert.equal(pinned.poster_versao_id, (await persisted(replacement)).versao_atual)
  assert.equal(pinned.sequencia, 3)
  await status(await api(`midias/${video.uuid}/poster`, df, 'POST', { imagem: replacement.id }), [200])
  assert.equal((await persisted(video)).versao_atual, customized.versao_atual)
  assert.equal(hash(await readAsset(video, df, 'poster')), hash(await readAsset(replacement, df)))
  await status(await download(video, rj, 'poster'), [404])
  await status(await api(`midias/${video.uuid}/publicar`, df, 'POST', {}), [409])
  assert.equal((await persisted(video)).publicado, false)
})

async function persistLegacyMediaFixture(statement: string, values: unknown[]) {
  const client = await connectFixture(payload)
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL session_replication_role = 'replica'")
    await client.query(statement, values)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    await client.end()
  }
}

test('Publicação e leitura de pôster publicado recusam imagens inválidas ou fora do âmbito', async () => {
  approvedPoster = await ready(df2, 'poster-autorizado.png', png)
  await status(await api(`midias/${approvedPoster.uuid}/publicar`, df2, 'POST', { alt: 'Retângulo transparente de teste' }), [200])
  approvedPoster = await persisted(approvedPoster)
  await status(await api(`midias/${foreign.uuid}/publicar`, rj, 'POST', { alt: 'Imagem fictícia do Rio' }), [200])

  const pool = mediaPool(payload)
  await status(await api(`midias/${video.uuid}/poster`, df, 'POST', { imagem: approvedPoster.id }), [200])
  const previousVersion = (await persisted(video)).versao_atual
  await status(await api(`midias/${video.uuid}/poster`, df, 'POST', { imagem: replacement.id }), [200])
  await status(await api(`midias/${video.uuid}/poster`, df, 'POST', { imagem: approvedPoster.id }), [200])
  assert.notEqual((await persisted(video)).versao_atual, previousVersion)
  const candidates = [
    { id: 2_000_000_000 },
    { id: replacement.id },
    { id: foreign.id },
    { id: video.id },
    { id: approvedPoster.id, phase: 'falhou' },
    { id: approvedPoster.id, invalidDigest: true },
    { id: approvedPoster.id, missingDerivative: true },
    { id: approvedPoster.id, alt: '  ' },
    { id: approvedPoster.id, alt: String.fromCodePoint(0x200B) },
    { id: approvedPoster.id, alt: 'a'.repeat(251) },
  ]
  try {
    for (const candidate of candidates) {
      // Estados legados de teste são gravados diretamente; as recusas usam a aplicação.
      await pool.query(`
        UPDATE midias SET fase = $2, digest = $3, otimizado = $4, alt = $5 WHERE id = $1
      `, [approvedPoster.id, candidate.phase ?? 'pronta', candidate.invalidDigest ? null : approvedPoster.digest,
        candidate.missingDerivative ? null : approvedPoster.otimizado, candidate.alt ?? approvedPoster.alt])
      await persistLegacyMediaFixture('UPDATE midias SET posterior = $2, publicado = false WHERE id = $1', [video.id, candidate.id])
      const beforeAttempt = await persisted(video)
      await status(await api(`midias/${video.uuid}/publicar`, df, 'POST', {}), [409])
      if (candidate.id === foreign.id) {
        await status(await api(`midias/${video.uuid}/publicar`, geral, 'POST', {}), [409])
      }
      assert.deepEqual(await persisted(video), beforeAttempt)
      await pool.query('UPDATE midias SET publicado = true WHERE id = $1', [video.id])
      await status(await download(video, df, 'poster'), [403, 404])
    }
  } finally {
    await pool.query("UPDATE midias SET fase = 'pronta', digest = $2, otimizado = $3, alt = $4 WHERE id = $1",
      [approvedPoster.id, approvedPoster.digest, approvedPoster.otimizado, approvedPoster.alt])
    await persistLegacyMediaFixture('UPDATE midias SET posterior = $2, publicado = false WHERE id = $1', [video.id, approvedPoster.id])
  }
})

test('Publicação concorrente revalida a seleção e a aprovação depois das travas', async () => {
  const pool = mediaPool(payload)
  const changes = [
    { sql: 'UPDATE midias SET posterior = $2 WHERE id = $1', values: [video.id, replacement.id] },
    { sql: 'UPDATE midias SET publicado = false WHERE id = $1', values: [approvedPoster.id] },
  ]
  for (const change of changes) {
    const holder = await connectFixture(payload)
    let publication: Promise<Response> | undefined
    try {
      await holder.query('BEGIN')
      // O fixture simula um escritor externo legado para manter o ensaio de bloqueios do pôster.
      await holder.query("SET LOCAL session_replication_role = 'replica'")
      const { rows: [{ pid }] } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      await holder.query(change.sql, change.values)
      publication = api(`midias/${video.uuid}/publicar`, df, 'POST', {})
      for (let attempt = 0; ; attempt++) {
        const { rows: [{ waiting }] } = await pool.query<{ waiting: boolean }>(`
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting
        `, [pid])
        if (waiting) break
        assert.ok(attempt < 150, 'A publicação deveria esperar pela linha alterada.')
        await delay(20)
      }
      await holder.query('COMMIT')
      await status(await publication, [409])
      assert.equal((await persisted(video)).publicado, false)
    } finally {
      await holder.query('ROLLBACK')
      await holder.end()
      await publication?.catch(() => undefined)
      await pool.query('UPDATE midias SET posterior = $2 WHERE id = $1', [video.id, approvedPoster.id])
      await pool.query('UPDATE midias SET publicado = true WHERE id = $1', [approvedPoster.id])
    }
  }
})

test('Pôster validado e publicado por outra conta da mesma unidade permite publicar o vídeo', async () => {
  assert.equal(Number((await persisted(video)).posterior), approvedPoster.id)
  await status(await api(`midias/${video.uuid}/publicar`, df, 'POST', {}), [200])
  assert.equal((await persisted(video)).publicado, true)
  assert.equal(hash(await readAsset(video, df, 'poster')), hash(await readAsset(approvedPoster, df)))
  await status(await download(video, undefined, 'poster'), [403])
  await status(await download(video, rj, 'poster'), [404])
  await status(await api(`midias/${video.uuid}/poster`, df, 'POST', { segundo: 1 }), [409])
})

test('Capas estrangeiras são recusadas e rastros publicado, rascunho e versão protegem objetos', async () => {
  await status(await api(`regionais/${dfUnit.id}`, df, 'PATCH', { capaMidia: foreign.id }), [403])
  await status(await api('eventos', df, 'POST', { titulo: 'Vínculo inválido', capaMidia: foreign.id }), [403])
  await status(await api('diretoria', geral, 'POST', { cargo: 'Diretor fictício', ordem: 0, nomePublico: 'Nome fictício', capaMidia: image.id }), [403])
  await status(await api('agenda', df, 'POST', { titulo: 'Mídia em rascunho', _status: 'published', capaMidia: image.id }), [403])
  await status(await api(`midias/${image.uuid}/publicar`, df, 'POST', { alt: 'Retângulo laranja vertical fictício' }), [200])
  const agenda = await write('agenda', df, {
    titulo: 'Agenda com mídia fictícia', _status: 'published', capaMidia: image.id, categoria: 1,
    organizador: 'Organizador fictício', situacao: 'confirmado', periodo: { inicio: { ano: 2026 } },
  })
  await write(`agenda/${agenda.id}?draft=true`, df, { titulo: 'Rascunho com substituição', _status: 'draft', capaMidia: replacement.id }, true)
  const current = await json<Doc>(await api(`agenda/${agenda.id}?depth=2`, df))
  assert.equal(current.capaMidia, image.id)
  const draft = await json<Doc>(await api(`agenda/${agenda.id}?draft=true&depth=2`, df))
  assert.equal(draft.capaMidia, replacement.id)
  const bytes = hash(await readAsset(image, df))
  for (const asset of [image, replacement]) await status(await api(`midias/${asset.id}`, df, 'DELETE'), [403, 404])
  await status(await api(`midias/${replacement.uuid}/publicar`, df, 'POST', { alt: 'Imagem transparente de teste' }), [200])
  await write(`agenda/${agenda.id}`, df, { _status: 'published', capaMidia: replacement.id }, true)
  const old = (await json<{ docs: Doc[] }>(await api(`agenda/versions?where[parent][equals]=${agenda.id}&depth=0`, df))).docs
    .find(entry => (entry.version as Doc).capaMidia === image.id)
  assert.ok(old)
  await status(await api(`agenda/versions/${old.id}?draft=true`, rj, 'POST'), [403, 404])
  await status(await api(`midias/${image.id}`, geral, 'DELETE'), [403, 404])
  assert.equal(hash(await readAsset(image, df)), bytes)
  await status(await download(image), [403])
})

test('Trabalho interrompido pode ser retomado; falha temporária e repetição mantêm o original', async () => {
  const asset = await upload(df2, await reserve(df2, 'retentativa.mov', footage.length, 'video'), footage)
  assert.equal((await worker({ POC_FFMPEG: '/caminho-ficticio-inexistente' })).length, 0)
  const failed = await persisted(asset)
  assert.equal(failed.fase, 'falhou')
  assert.equal(Number(failed.tentativa), 1)
  await status(await api(`midias/${asset.uuid}/repetir`, rj, 'POST'), [404])
  await status(await api(`midias/${asset.uuid}/repetir`, df2, 'POST'), [202])
  await status(await api(`midias/${asset.uuid}/repetir`, df2, 'POST'), [409])
  const interrupted = spawn(process.execPath, ['scripts/media-worker.ts'], {
    env: { ...process.env, TMPDIR: dir }, detached: true, stdio: 'ignore',
  })
  const exited = once(interrupted, 'exit')
  try {
    for (let attempt = 0; (await persisted(asset)).fase !== 'processando'; attempt++) {
      assert.ok(attempt < 150 && interrupted.exitCode === null, 'O worker não assumiu o trabalho.')
      await delay(25)
    }
  } finally {
    if (interrupted.pid && interrupted.exitCode === null) process.kill(-interrupted.pid, 'SIGKILL')
    await exited
  }
  assert.equal((await persisted(asset)).fase, 'processando')
  await mediaPool(payload).query("UPDATE midias SET expira = now() - interval '1 second' WHERE id = $1", [asset.id])
  assert.equal((await worker()).length, 1)
  const recovered = await persisted(asset)
  assert.equal(recovered.fase, 'pronta')
  assert.equal(Number(recovered.tentativa), 3)
  assert.equal(recovered.origem, failed.origem)
  const workerDir = (await readdir(dir)).find(name => name.startsWith('ospapas-worker-'))
  assert.ok(workerDir)
  assert.deepEqual(await readdir(join(dir, workerDir)), [])
  const uploadsDir = (await readdir(dir)).find(name => name.startsWith('ospapas-envios-'))
  assert.ok(uploadsDir)
  const abandoned = await mkdtemp(join(dir, uploadsDir, 'envio-'))
  await writeFile(join(abandoned, 'entrada'), 'arquivo parcial fictício')
  const expired = new Date(Date.now() - 11 * 60_000)
  await utimes(abandoned, expired, expired)
  await worker()
  assert.deepEqual(await readdir(join(dir, uploadsDir)), [])
})

test('HEIC recebe recusa explícita no envio e o estado informa apenas bytes confirmados', async () => {
  const fixture = await readFile(new URL('fixtures/sintetico-hevc.heic', import.meta.url))
  const asset = await reserve(df2, 'imagem-ficticia.jpg', fixture.length)
  const path = `midias/${asset.uuid}`
  const before = await json<{ fase: string; bytesReservados: number; bytesConfirmados: number }>(
    await api(path + '/processamento', df2))
  assert.equal(before.fase, 'reservada')
  assert.equal(before.bytesReservados, fixture.length)
  assert.equal(before.bytesConfirmados, 0)
  const refused = await status(await api(path + '/envio', df2, 'PUT', fixture), [415])
  assert.match(await refused.text(), /HEIC\/HEIF indisponível/)
  assert.equal((await persisted(asset)).fase, 'falhou')
  await status(await api(path + '/processamento', rj), [404])
})

test('Cotas reservadas são aplicadas e recuperadas após expiração', async () => {
  const asset = await reserve(rj, 'abandonado.mov', 200 * MiB, 'video')
  const candidate = { arquivo: 'proxima.mov', tipo: 'video', tamanho: 57 * MiB }
  await status(await api('midias/reserva', rj, 'POST', candidate), [409])
  await mediaPool(payload).query("UPDATE midias SET expira = now() - interval '1 second' WHERE id = $1", [asset.id])
  await worker()
  assert.equal((await persisted(asset)).fase, 'falhou')
  await assert.rejects(fetchObject(originalKey(asset.uuid)))
  await status(await api('midias/reserva', rj, 'POST', candidate), [201])
})

test('Geral processa mídia privada de Subsede Representativa ativa e Regional fica isolado', async () => {
  const representative = await write('regionais', geral, {
    nome: 'Representação de mídia', tipo: 'subsede_representativa', slug: 'representacao-midia', paginaPropria: true,
  })
  await status(await api(`regionais/${representative.id}`, df), [403, 404])
  const request = { arquivo: 'representacao.png', tipo: 'imagem', tamanho: png.length, regional: representative.id }
  await status(await api('midias/reserva', df, 'POST', request), [403])
  const asset = await upload(geral, await json<Stored>(await api('midias/reserva', geral, 'POST', request), 201), png)
  await workOnce(payload)
  assert.equal((await persisted(asset)).fase, 'pronta')
  assert.equal((await persisted(asset)).publicado, false)
  await status(await download(asset, df), [404])
  await status(await download(asset, geral), [200])
})

test('mudança de autoridade durante o processamento impede confirmar o derivado', async () => {
  const email = `processamento-${suffix}@example.invalid`
  const owner = await write('users', geral, { nome: 'Operador de teste', perfil: 'regional', regional: dfUnit.id, email, password })
  const session = await login(email)
  const unique = await sharp({ create: { width: 31, height: 21, channels: 3, background: 'navy' } }).png().toBuffer()
  const asset = await upload(session, await reserve(session, 'autoridade.png', unique.length), unique)
  const client = storage().client
  const reachedStorage = Promise.withResolvers<void>()
  const releaseStorage = Promise.withResolvers<void>()
  const middleware = 'pausarGravacaoDeDerivado'
  let paused = false
  client.middlewareStack.add((next, context) => async args => {
    const input = args.input as PutObjectCommandInput
    if (!paused && context.commandName === 'PutObjectCommand' && input.Key?.includes(`/derivados/${asset.uuid}/`)) {
      paused = true
      reachedStorage.resolve()
      await releaseStorage.promise
    }
    return next(args)
  }, { step: 'initialize', name: middleware })
  const processing = workOnce(payload)
  try {
    await Promise.race([reachedStorage.promise, processing.then(() => assert.fail('O worker não iniciou o derivado.'))])
    await write(`users/${owner.id}`, geral, { regional: rjUnit.id }, true)
  } finally {
    releaseStorage.resolve()
    client.middlewareStack.remove(middleware)
    await processing
  }
  const interrupted = await persisted(asset)
  assert.equal(interrupted.fase, 'pendente')
  assert.equal(interrupted.otimizado, null)
  assert.equal(interrupted.publicado, false)
  await assert.rejects(fetchObject(`privado/derivados/${asset.uuid}/${interrupted.tentativa}/otimizado`), { name: 'NoSuchKey' })
  await workOnce(payload)
  assert.equal((await persisted(asset)).tentativa, interrupted.tentativa)
  await status(await api(`midias/${asset.uuid}/repetir`, rj, 'POST'), [404])
  await status(await api(`midias/${asset.uuid}/repetir`, geral, 'POST'), [202])
  await workOnce(payload)
  assert.equal((await persisted(asset)).fase, 'pronta')
})

test('processamento legado sem autoria da tentativa exige nova autorização', async () => {
  const asset = await upload(geral, await reserve(geral, 'pendencia-legada.png', png.length), png)
  await mediaPool(payload).query('UPDATE midias SET operador_processamento = NULL, tentativa = 1 WHERE id = $1', [asset.id])
  await workOnce(payload)
  const pending = await persisted(asset)
  assert.equal(pending.fase, 'pendente')
  assert.equal(Number(pending.tentativa), 1)
  assert.equal(pending.otimizado, null)
  await status(await api(`midias/${asset.uuid}/repetir`, geral, 'POST'), [202])
  await workOnce(payload)
  assert.equal((await persisted(asset)).fase, 'pronta')
})

test('versão de imagem preserva identidade, integridade e privilégios SQL', async () => {
  const row = await persisted(image)
  assert.ok(row.versao_atual)
  assert.equal(row.id, image.id)
  assert.equal(row.uuid, image.uuid)
  const result = await json<{ versaoAtual: string }>(await api(`midias/${image.uuid}/versao-atual`, df))
  assert.deepEqual(result, { versaoAtual: row.versao_atual })
  await status(await api(`midias/${image.uuid}/versao-atual`, rj), [404])
  const pool = mediaPool(payload)
  const { rows: [version] } = await pool.query('SELECT * FROM midias_versoes WHERE id=$1', [row.versao_atual])
  const bytes = Buffer.from(await (await fixtureMediaFile(mediaPool(payload), row.otimizado)).Body!.transformToByteArray())
  assert.deepEqual(version.arquivos.otimizado, { chave: row.otimizado, sha256: hash(bytes), tamanho: bytes.length })
  assert.equal(version.sequencia, 1)
  assert.equal(version.anterior, null)
  assert.ok(version.confirmado_por && version.correlacao)
  for (const sql of [
    'UPDATE midias SET versao_atual = NULL WHERE id=$1',
    'UPDATE midias SET geracao_divulgacao = 0 WHERE id=$1',
    'DELETE FROM midias_versoes WHERE midia_id=$1',
    'UPDATE midias_versoes SET largura=largura+1 WHERE midia_id=$1',
  ]) await assert.rejects(pool.query(sql, [row.id]), { code: '42501' })
  const owner = await connectFixture(payload, 'DATABASE_MIGRATION_URL')
  try {
    await assert.rejects(owner.query('UPDATE midias_versoes SET largura=1 WHERE midia_id=$1', [row.id]), { code: '23514' })
    await assert.rejects(owner.query('UPDATE midias SET versao_atual=$2 WHERE id=$1', [foreign.id, row.versao_atual]), { code: '23503' })
  } finally {
    await owner.end()
  }
  await pool.query('UPDATE midias SET arquivo=$2 WHERE id=$1', [row.id, 'rotulo-editorial.png'])
  const renamed = await persisted(row)
  assert.equal(renamed.versao_atual, row.versao_atual)
  assert.equal(renamed.geracao_divulgacao, row.geracao_divulgacao)
})

test('conciliação legada exige objetos verificáveis e não duplica a versão', async () => {
  const asset = await upload(df, await reserve(df, 'imagem-legada.png', png.length), png)
  const pool = mediaPool(payload)
  const source = join(dir, 'legado.webp')
  const { width, height } = await sharp(png).resize(32, 32).webp().toFile(source)
  const optimized = `privado/derivados/${asset.uuid}/1/otimizado`
  const thumbnail = `privado/derivados/${asset.uuid}/1/miniatura`
  const { client: objectStore, bucket } = storage()
  await objectStore.send(new PutBucketVersioningCommand({ Bucket: bucket, VersioningConfiguration: { Status: 'Suspended' } }))
  try {
    const old = await storeFile(optimized, source, 'image/webp')
    assert.ok(!old.VersionId || old.VersionId === 'null')
  } finally {
    await objectStore.send(new PutBucketVersioningCommand({ Bucket: bucket, VersioningConfiguration: { Status: 'Enabled' } }))
  }
  const owner = await connectFixture(payload, 'DATABASE_MIGRATION_URL')
  try {
    await owner.query('INSERT INTO midias_objetos_legados VALUES ($1,$2),($1,$3)', [asset.id, optimized, thumbnail])
  } finally {
    await owner.end()
  }
  await pool.query(`UPDATE midias SET fase='pronta',otimizado=$2,miniatura=$3,largura=$4,altura=$5,tentativa=1 WHERE id=$1`,
    [asset.id, optimized, thumbnail, width, height])
  const path = `midias/${asset.uuid}/reconciliar-versao`
  const legacy = await status(await download(asset, df), [200])
  assert.equal(legacy.headers.get('X-Versao-Previa'), 'legada')
  await legacy.arrayBuffer()
  assert.equal((await persisted(asset)).versao_atual, null)
  await status(await api(`midias/${asset.uuid}/publicar`, df, 'POST', { alt: 'Imagem legada de teste' }), [409])
  await status(await api(path, df, 'POST'), [403])
  await status(await api(path, geral, 'POST'), [409])
  assert.equal((await persisted(asset)).versao_atual, null)
  await storeFile(thumbnail, source, 'image/webp')
  const confirmed = await json<{ versaoAtual: string }>(await api(path, geral, 'POST'))
  assert.equal((await persisted(asset)).versao_atual, confirmed.versaoAtual)
  const versioned = await status(await download(asset, df), [200])
  assert.equal(versioned.headers.get('X-Versao-Previa'), 'confirmada')
  assert.equal(versioned.headers.get('X-Identidade-Fisica'), 'legada')
  await versioned.arrayBuffer()
  await status(await api(`midias/${asset.uuid}/reconciliar-objetos`, df, 'POST'), [403])
  await pool.query("UPDATE midias SET fase='pendente' WHERE id=$1", [asset.id])
  await workOnce(payload)
  assert.notEqual((await persisted(asset)).versao_atual, confirmed.versaoAtual)
  assert.equal(await mediaIdentity(pool, optimized), undefined)
  const reconcile = () => api(`midias/${asset.uuid}/reconciliar-objetos`, geral, 'POST', { versao: confirmed.versaoAtual })
  assert.deepEqual(await json(await reconcile()), { objetosConfirmados: 3 })
  const historical = await mediaIdentity(pool, optimized)
  assert.ok(historical && historical.chave !== optimized && historical.versao_fisica !== 'null')
  const raw = await fetchObject(optimized)
  assert.ok(!raw.VersionId || raw.VersionId === 'null')
  assert.deepEqual(Buffer.from(await raw.Body!.transformToByteArray()), await readFile(source))
  assert.deepEqual(await json(await reconcile()), { objetosConfirmados: 3 })
  assert.equal((await mediaIdentity(pool, optimized)).id, historical.id)
  const reconciled = await status(await download(asset, df), [200])
  assert.equal(reconciled.headers.get('X-Identidade-Fisica'), 'fixada')
  await reconciled.arrayBuffer()
  const { rows } = await pool.query('SELECT sequencia, origem_operacao FROM midias_versoes WHERE midia_id=$1', [asset.id])
  assert.deepEqual(rows.sort((a,b) => a.sequencia-b.sequencia), [{ sequencia: 1, origem_operacao: 'reconciliar' }, { sequencia: 2, origem_operacao: 'processar' }])
  await status(await api(path, geral, 'POST'), [409])
  await status(await api(`midias/${asset.uuid}/publicar`, df, 'POST', { alt: 'Imagem legada de teste' }), [200])
})

test('derivado alterado antes da confirmação é rejeitado sem criar versão', async () => {
  const unique = await sharp({ create: { width: 107, height: 100, channels: 3, background: 'lime' } }).png().toBuffer()
  const asset = await upload(df2, await reserve(df2, 'integridade.png', unique.length), unique)
  const key = `privado/derivados/${asset.uuid}/1/otimizado`
  const wrong = join(dir, 'derivado-incorreto.png')
  await writeFile(wrong, Buffer.from('derivado incompatível'))
  const { client, bucket } = storage()
  let sabotaged = false
  client.middlewareStack.add((next, context) => async args => {
    const result = await next(args)
    const physical = (args.input as PutObjectCommandInput).Key
    if (!sabotaged && context.commandName === 'PutObjectCommand' && physical?.startsWith(key + '/')) {
      sabotaged = true
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: physical }))
      await storeFile(physical, wrong, 'image/webp')
    }
    return result
  }, { name: 'fixtureDerivadoIncorreto', step: 'initialize' })
  try {
    await workOnce(payload)
  } finally {
    client.middlewareStack.remove('fixtureDerivadoIncorreto')
  }
  assert.ok(sabotaged)
  const failed = await persisted(asset)
  assert.equal(failed.versao_atual, null)
  assert.equal(failed.fase, 'falhou')
  assert.equal(await mediaIdentity(mediaPool(payload), key), undefined)
})

test('falha na troca da versão reverte inserção e permite recuperar a tentativa vencida', async () => {
  const asset = await upload(df2, await reserve(df2, 'tentativa-transacional.png', png.length), png)
  const owner = await connectFixture(payload, 'DATABASE_MIGRATION_URL')
  const pool = mediaPool(payload)
  try {
    await owner.query(`
      CREATE FUNCTION public.fixture_recusar_versao() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = ${asset.id} AND NEW.versao_atual IS DISTINCT FROM OLD.versao_atual THEN
          RAISE EXCEPTION 'fixture: troca de versão interrompida';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fixture_recusar_versao BEFORE UPDATE ON public.midias
        FOR EACH ROW EXECUTE FUNCTION public.fixture_recusar_versao()
    `)
    await assert.rejects(workOnce(payload), /troca de versão interrompida/)
  } finally {
    await owner.query('DROP TRIGGER IF EXISTS fixture_recusar_versao ON public.midias; DROP FUNCTION IF EXISTS public.fixture_recusar_versao()')
    await owner.end()
  }
  const old = await persisted(asset)
  assert.equal(old.fase, 'processando')
  assert.equal(old.versao_atual, null)
  assert.equal((await pool.query('SELECT id FROM midias_versoes WHERE midia_id=$1', [asset.id])).rowCount, 0)
  const proof = async (chave: string) => {
    const bytes = Buffer.from(await (await fixtureMediaFile(mediaPool(payload), chave)).Body!.transformToByteArray())
    return { chave, sha256: hash(bytes), tamanho: bytes.length }
  }
  const prefix = `privado/derivados/${asset.uuid}/1`
  const { width, height } = await sharp(Buffer.from(await (await fixtureMediaFile(mediaPool(payload), prefix + '/otimizado')).Body!.transformToByteArray())).metadata()
  const files = {
    origem: await proof(old.origem), otimizado: await proof(prefix + '/otimizado'), miniatura: await proof(prefix + '/miniatura'),
  }
  const stale = await pool.connect()
  try {
    await stale.query('BEGIN')
    await stale.query('UPDATE midias SET tentativa=2 WHERE id=$1', [asset.id])
    await workerAudit(stale, old.operador_processamento, 'dev')
    assert.equal(await confirmVersion(stale, old, 'processar', {
      arquivos: files, largura: width, altura: height, tentativa: Number(old.tentativa),
    }), null)
  } finally {
    await stale.query('ROLLBACK')
    stale.release()
  }
  await pool.query("UPDATE midias SET expira=now()-interval '1 second' WHERE id=$1", [asset.id])
  await Promise.all([workOnce(payload), workOnce(payload)])
  const current = await persisted(asset)
  assert.equal(current.fase, 'pronta')
  assert.equal(Number(current.tentativa), Number(old.tentativa) + 1)
  assert.ok(current.versao_atual)
  const { rows } = await pool.query('SELECT sequencia FROM midias_versoes WHERE midia_id=$1', [asset.id])
  assert.deepEqual(rows, [{ sequencia: 1 }])
  const prior = await mediaIdentity(pool, `privado/derivados/${asset.uuid}/1/otimizado`)
  assert.ok(prior)
  assert.ok((await fetchObject(prior.chave, undefined, prior.versao_fisica)).Body)
  assert.ok((await fixtureMediaFile(mediaPool(payload), current.otimizado)).Body)
})

async function reviewVideo(name: string) {
  const path = join(dir, name + '.mp4')
  await exec('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=10',
    '-t', '1', '-threads', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path])
  const bytes = await readFile(path)
  const asset = await upload(df, await reserve(df, name + '.mp4', bytes.length, 'video'), bytes)
  await workOnce(payload)
  const row = await persisted(asset)
  assert.equal(row.fase, 'pronta')
  return row
}

test('prévia confirmada exige a versão fixada do pôster e mantém Range dos derivados', async () => {
  const movie = await reviewVideo('previa')
  const picture = await upload(df, await reserve(df, 'poster-previa.png', png.length), png)
  await workOnce(payload)
  const pool = mediaPool(payload)
  const setPoster = () => api(`midias/${movie.uuid}/poster`, df, 'POST', { imagem: picture.id })
  await status(await setPoster(), [200])
  const original = await persisted(picture)
  assert.equal(hash(await readAsset(movie, df, 'poster')), hash(await readAsset(picture, df)))

  // Simula nova versão da imagem pelo worker enquanto o vídeo mantém a referência antiga.
  await pool.query("UPDATE midias SET fase='pendente' WHERE id=$1", [picture.id])
  await workOnce(payload)
  const replacement = await persisted(picture)
  assert.notEqual(replacement.versao_atual, original.versao_atual)
  await status(await download(movie, df, 'poster'), [404])
  await status(await download(movie, rj, 'poster'), [404])
  await status(await setPoster(), [200])
  assert.equal(hash(await readAsset(movie, df, 'poster')), hash(await readAsset(picture, df)))

  const full = await readAsset(movie, df)
  const partial = await status(await download(movie, df, 'otimizado', { Range: 'bytes=0-31' }), [206])
  assert.equal(partial.headers.get('Content-Range'), `bytes 0-31/${full.length}`)
  assert.equal(partial.headers.get('X-Versao-Previa'), 'confirmada')
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), full.subarray(0, 32))
  await status(await download(movie, rj, 'otimizado', { Range: 'bytes=0-31' }), [404])

  for (const field of ['otimizado', 'miniatura'] as const) {
    await pool.query(`UPDATE midias SET ${field}=$2 WHERE id=$1`, [movie.id, replacement.otimizado])
    try {
      await status(await download(movie, df, field), [404])
    } finally {
      await pool.query(`UPDATE midias SET ${field}=$2 WHERE id=$1`, [movie.id, movie[field]])
    }
  }
})

test('confirmação SQL restringe tentativa, reutilização exata, autoridade e barreiras', async () => {
  const movie = await reviewVideo('protecao-confirmacao')
  const pool = mediaPool(payload)
  const { rows: [previous] } = await pool.query<{ arquivos: MediaFiles; duracao: string }>(
    'SELECT arquivos,duracao FROM midias_versoes WHERE id=$1', [movie.versao_atual],
  )
  const { rows: [foreignAccount] } = await pool.query<{ id: number }>(
    'SELECT id FROM users WHERE regional_id=$1 AND ativo', [rjUnit.id],
  )
  assert.ok(previous.arquivos.poster)
  const attempt = Number(movie.tentativa) + 1
  const poster = { ...previous.arquivos.poster, chave: `privado/derivados/${movie.uuid}/${attempt}/poster` }
  const posterFile = join(dir, 'poster-confirmacao.webp')
  await writeFile(posterFile, Buffer.from(await (await fixtureMediaFile(mediaPool(payload), movie.poster)).Body!.transformToByteArray()))
  const stored = await storeFile(poster.chave, posterFile, 'image/webp')
  assert.ok(stored.VersionId)
  const { bucket, destination } = storage()
  const args = { largura: Number(movie.largura), altura: Number(movie.altura), duracao: Number(previous.duracao),
    tentativa: attempt, arquivos: { ...previous.arquivos, poster, miniatura: poster } }

  const client = await pool.connect()
  const owner = await connectFixture(payload, 'DATABASE_MIGRATION_URL')
  const schedule = async (second: number | null) => {
    const { rows: [row] } = await client.query<Stored>(`
      UPDATE midias SET fase='processando', tentativa=$2, segundo=$3, expira=now()+interval '1 minute'
      WHERE id=$1 RETURNING *
    `, [movie.id, attempt, second])
    return row
  }
  try {
    await owner.query('UPDATE poc_recovery_guard SET bloqueado=true WHERE id=1')
    try {
      await client.query('BEGIN')
      const row = await schedule(0)
      await workerAudit(client, row.operador_processamento, 'dev')
      assert.equal(await confirmVersion(client, row, 'processar', args), null)
    } finally {
      await client.query('ROLLBACK')
      await owner.query('UPDATE poc_recovery_guard SET bloqueado=false WHERE id=1')
    }

    await client.query('BEGIN')
    const full = await schedule(null)
    await workerAudit(client, full.operador_processamento, 'dev')
    assert.equal(await confirmVersion(client, full, 'processar', args), null)
    const current = await schedule(0)
    await workerAudit(client, foreignAccount.id, 'dev')
    assert.equal(await confirmVersion(client, current, 'processar', args), null)
    await workerAudit(client, current.operador_processamento, 'dev')
    assert.equal(await confirmVersion(client, current, 'processar', { ...args, tentativa: attempt - 1 }), null)
    assert.equal(await confirmVersion(client, current, 'processar', { ...args, arquivos: previous.arquivos }), null)
    for (const invalid of [{ sha256: 'f'.repeat(64) }, { tamanho: args.arquivos.otimizado.tamanho + 1 }]) {
      const files = { ...args.arquivos, otimizado: { ...args.arquivos.otimizado, ...invalid } }
      assert.equal(await confirmVersion(client, current, 'processar', { ...args, arquivos: files }), null)
    }

    await client.query('SAVEPOINT antes_intencao')
    const intent = await client.query<{ accepted: boolean }>(
      'SELECT public.poc_security_apply($1,$2) AS accepted',
      securityProof(['register', randomUUID(), randomUUID(), 'dev', 'midias', movie.id]),
    )
    assert.equal(intent.rows[0].accepted, true)
    await workerAudit(client, current.operador_processamento, 'hml')
    assert.equal(await confirmVersion(client, current, 'processar', args), null)
    await client.query('ROLLBACK TO SAVEPOINT antes_intencao')
    assert.equal(await confirmVersion(client, current, 'processar', args), null, 'Derivado sem vínculo físico é recusado.')
    await client.query('ROLLBACK')
    await owner.query(`
      WITH objeto AS (
        INSERT INTO midias_objetos(regional_id,ambiente,destino,bucket,chave,versao_fisica,sha256,tamanho,mime,receita,origem)
        VALUES ($1,'dev',$2,$3,$4,$5,$6,$7,'image/webp','video:poster:v1',$8) RETURNING id
      )
      INSERT INTO midias_objetos_vinculos SELECT $4,$8,id FROM objeto
    `, [dfUnit.id, destination, bucket, poster.chave, stored.VersionId, poster.sha256, poster.tamanho, movie.id])
    await client.query('BEGIN')
    const authorized = await schedule(0)
    await workerAudit(client, authorized.operador_processamento, 'dev')
    const confirmed = await confirmVersion(client, authorized, 'processar', args)
    assert.ok(confirmed)
    assert.equal(await confirmVersion(client, authorized, 'processar', args), null)
    const { rows } = await client.query('SELECT sequencia,anterior,arquivos FROM midias_versoes WHERE id=$1', [confirmed])
    assert.deepEqual(rows, [{ sequencia: 2, anterior: movie.versao_atual, arquivos: args.arquivos }])
    await client.query('COMMIT')
  } finally {
    await client.query('ROLLBACK')
    client.release()
    await owner.end()
  }
})

test('identidade física deduplica envios simultâneos no mesmo âmbito e mantém versões e cotas lógicas', async () => {
  const pool = mediaPool(payload)
  const pixels = await sharp({ create: { width: 66, height: 39, channels: 3, background: 'indigo' } }).png().toBuffer()
  const summary = async () => json<{ fisico: { bytes: number }; logico: { regional: number; utilizados: number; reservados: number }[] }>(
    await api('midias/consumo', geral))
  const before = await json<{ fisico: { bytes: number }; logico: { regional: number; utilizados: number; reservados: number }[] }>(
    await api('midias/consumo', geral))
  const a = await reserve(df, 'repetida-a.png', pixels.length)
  const b = await reserve(df2, 'repetida-b.png', pixels.length)
  const c = await reserve(rj, 'repetida-c.png', pixels.length)
  await Promise.all([upload(df, a, pixels), upload(df2, b, pixels), upload(rj, c, pixels)])
  const uploaded = await summary()
  assert.equal(uploaded.fisico.bytes - before.fisico.bytes, 2 * pixels.length)
  assert.equal(uploaded.logico.find(scope => scope.regional === dfUnit.id)!.utilizados -
    (before.logico.find(scope => scope.regional === dfUnit.id)?.utilizados ?? 0), pixels.length * 2)
  const restricted = await json<{ regime: string; logico: { regional: number }[] }>(await api('midias/consumo', rj))
  assert.deepEqual(Object.keys(restricted).sort(), ['logico','regime'])
  assert.deepEqual(restricted.logico.map(scope => scope.regional), [rjUnit.id])
  for (const asset of [a,b,c]) {
    await workOnce(payload)
    assert.equal((await persisted(asset)).fase, 'pronta')
  }
  const [left, same, other] = await Promise.all([a,b,c].map(persisted))
  for (const role of ['origem','otimizado','miniatura'] as const) {
    const [x,y,z] = await Promise.all([left, same, other].map(item => mediaIdentity(pool, item[role])))
    assert.ok(x?.versao_fisica && y && z)
    assert.equal(x.id, y.id)
    assert.notEqual(x.id, z.id)
    assert.notEqual(x.chave, left[role])
  }
  assert.notEqual(left.versao_atual, same.versao_atual)
  assert.equal(Number((await pool.query('SELECT count(*) FROM midias_objetos_vinculos WHERE midia_id=$1', [a.id])).rows[0].count), 3)
  await status(await download(same, rj), [404])
  const preview = await status(await download(same, df, 'otimizado', { Range: 'bytes=0-15' }), [206])
  assert.equal(preview.headers.get('X-Identidade-Fisica'), 'fixada')
  assert.equal((await preview.arrayBuffer()).byteLength, 16)
  const metadata = await json<Doc>(await api(`midias/${same.id}?depth=0`, df))
  assert.ok(!JSON.stringify(metadata).includes((await mediaIdentity(pool, same.otimizado)).versao_fisica))
})

test('reaproveitamento nacional e arquivamento preservam fotografia independente e seus usos', async () => {
  const pool = mediaPool(payload)
  const photo = await ready(df, 'foto-membro.png', await sharp({
    create: { width: 63, height: 38, channels: 3, background: 'pink' },
  }).png().toBuffer())
  const member = await write('membros', df, { titulo: 'Membro fictício', patente: 2, ordem: 0, fotoMidia: photo.id })
  const path = `midias/${photo.uuid}/reaproveitar-diretoria`
  await status(await api(path, df, 'POST', { membro: member.id }), [403])
  await status(await api(path, geral, 'POST', { membro: member.id + 100000 }), [409])
  const national = await json<Stored>(await api(path, geral, 'POST', { membro: member.id, alt: 'Retrato nacional em teste' }), 201)
  const result = await persisted(national)
  assert.equal(result.publicado, false)
  assert.equal(result.alt, 'Retrato nacional em teste')
  assert.notEqual(result.versao_atual, photo.versao_atual)
  assert.equal((await mediaIdentity(pool, result.otimizado)).id, (await mediaIdentity(pool, photo.otimizado)).id)
  await status(await download(result, df), [404])
  await status(await api(`midias/${result.uuid}/publicar`, geral, 'POST'), [200])
  const director = await write('diretoria', geral, {
    nomePublico: 'Nome fictício na Diretoria', cargo: 'Cargo de teste', ordem: 1, capaMidia: result.id,
  })
  await pool.query('UPDATE midias SET arquivo=$2,alt=$3 WHERE id=$1', [photo.id, 'renomeada.png', 'Novo alt regional'])
  const event = await write('eventos', df, { titulo: 'Galeria existente para ensaio de retenção' })
  const item = randomUUID()
  await pool.query('INSERT INTO eventos_galeria(_order,_parent_id,id,midia_id) VALUES (1,$1,$2,$3)', [event.id, item, photo.id])
  await status(await api(`midias/${photo.uuid}/arquivar`, rj, 'POST'), [404])
  await status(await api(`midias/${photo.uuid}/arquivar`, df, 'POST'), [200])
  await status(await api(path, geral, 'POST', { membro: member.id }), [409])
  await assert.rejects(pool.query('UPDATE regionais SET capa_midia_id=$1 WHERE id=$2', [photo.id, dfUnit.id]), { code: '23514' })
  assert.equal((await json<Doc>(await api(`membros/${member.id}?depth=0`, df))).fotoMidia, photo.id)
  const editing = await pool.connect()
  try {
    await editing.query('BEGIN')
    await editing.query('DELETE FROM eventos_galeria WHERE id=$1', [item])
    await editing.query('INSERT INTO eventos_galeria(_order,_parent_id,id,midia_id) VALUES (2,$1,$2,$3)', [event.id, item, photo.id])
    await editing.query('COMMIT')
  } finally {
    await editing.query('ROLLBACK')
    editing.release()
  }
  await assert.rejects(pool.query('INSERT INTO eventos_galeria(_order,_parent_id,id,midia_id) VALUES (3,$1,$2,$3)',
    [event.id, randomUUID(), photo.id]), { code: '23514' })
  await write(`membros/${member.id}`, df, { fotoMidia: null }, true)
  await write(`membros/${member.id}`, geral, { regional: rjUnit.id }, true)
  assert.equal((await json<Doc>(await api(`diretoria/${director.id}?depth=0`, geral))).capaMidia, result.id)
  assert.equal((await persisted(national)).alt, 'Retrato nacional em teste')
  await status(await api(`midias/${result.uuid}/repetir`, geral, 'POST'), [409])
  const owner = await connectFixture(payload, 'DATABASE_MIGRATION_URL')
  try {
    await assert.rejects(owner.query(`
      INSERT INTO midias_versoes(midia_id,sequencia,anterior,arquivos,mime,largura,altura,confirmado_por,correlacao,origem_operacao)
      SELECT midia_id,sequencia+1,id,arquivos,mime,largura,altura,confirmado_por,gen_random_uuid(),'reconciliar'
      FROM midias_versoes WHERE id=$1
    `, [result.versao_atual]), /referência nacional conserva sua versão de origem/i)
  } finally {
    await owner.end()
  }
  await assert.rejects(pool.query('DELETE FROM midias_objetos_vinculos WHERE midia_id=$1', [photo.id]), { code: '42501' })
  await status(await api(`midias/${photo.uuid}/desarquivar`, df, 'POST'), [200])
  assert.deepEqual(await json(await api(`midias/${photo.uuid}/arquivamento`, df)), { arquivada: false })
})


test('incidente tardio impede confirmação, conserva a versão anterior e atinge os vínculos compartilhados', async () => {
  const pool = mediaPool(payload)
  const bytes = await sharp({ create: { width: 43, height: 32, channels: 3, background: 'lavender' } }).png().toBuffer()
  const first = await ready(df, 'original-anterior.png', bytes)
  const sibling = await ready(df2, 'objeto-compartilhado.png', bytes)
  const version = first.versao_atual
  const shared = await mediaIdentity(pool, sibling.otimizado)
  assert.ok(shared)
  const { client, bucket } = storage()
  const noIncident = async () => Number((await pool.query('SELECT count(*) FROM midias_objetos_incidentes WHERE objeto_id=$1', [shared.id])).rows[0].count)
  client.middlewareStack.add((next, context) => async args => {
    if (context.commandName === 'HeadObjectCommand' && (args.input as { Key?: string }).Key === shared.chave) {
      throw Object.assign(new Error('Tempo de resposta fictício esgotado'), { name: 'TimeoutError' })
    }
    return next(args)
  }, { step: 'initialize', name: 'timeoutObjeto' })
  try {
    await assert.rejects(fetchMediaObject(pool, sibling.otimizado), { name: 'TimeoutError' })
    assert.equal(await noIncident(), 0)
  } finally {
    client.middlewareStack.remove('timeoutObjeto')
  }
  await pool.query("UPDATE midias SET fase='pendente' WHERE id=$1", [first.id])
  let removed: string | undefined
  try {
    await workOnce(payload, async () => {
      const current = await persisted(first)
      const ref = await mediaIdentity(pool, `privado/derivados/${first.uuid}/${current.tentativa}/otimizado`)
      assert.equal(ref.id, shared.id)
      removed = (await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: ref.chave }))).VersionId
      assert.ok(removed)
    })
  } finally {
    if (removed) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: shared.chave, VersionId: removed }))
  }
  assert.equal((await persisted(first)).versao_atual, version)
  assert.equal((await persisted(first)).fase, 'falhou')
  assert.equal(await noIncident(), 1)
  assert.equal((await client.send(new HeadObjectCommand({ Bucket: bucket, Key: shared.chave }))).VersionId, shared.versao_fisica)
  await status(await download(sibling, df2), [404])
  await status(await download(sibling, df2, 'miniatura'), [200])
})

type QuotaPolicy = { revisao: string; regime: string; global: number; nacional: number | null; unidades: { unidade: number; bytes: number }[] }
type QuotaUsage = { regional: number | null; ativa: boolean; utilizados: number; reservados: number; comprometidos: number;
  disponivel: number; cota: number; percentual: number | null; inconclusos: number; medicao: string; estado: string }

test('cotas distribuem capacidade atomicamente, isolam consultas e preservam compromissos de envio', async () => {
  const quotas = 'configuracoes/cotas'
  const readSettings = async () => json<{ cotas: QuotaPolicy; catalogos: string[]; tecnicos: object }>(await api('configuracoes', geral))
  const first = await readSettings()
  assert.deepEqual(first.cotas, { revisao: '1', regime: 'compartilhado', global: 512 * MiB, nacional: null, unidades: [], naoDistribuida: null })
  assert.deepEqual(first.catalogos, ['patentes','categoriasAtividades','tiposFilantropia'])
  assert.doesNotMatch(JSON.stringify(first), /segredo|postgresql|amazonaws|coordination|credencial/i)
  const catalogs = await Promise.all(first.catalogos.map(async collection => json<{ totalDocs: number }>(await api(collection, geral))))
  assert.deepEqual(catalogs.map(c => c.totalDocs), [5,9,12])
  await status(await api('configuracoes', rj), [403])
  await status(await api(quotas, rj, 'PUT', {}), [403])
  await status(await api(quotas, geral, 'PUT', {}), [428])
  const match = (revisao: string) => ({ 'If-Match': JSON.stringify(revisao) })
  const pool = mediaPool(payload)
  for (const command of ['UPDATE midias_politica_cotas SET global=0','DELETE FROM midias_envios_cota','DELETE FROM midias_cotas_unidades']) {
    await assert.rejects(pool.query(command), { code: '42501' })
  }
  await assert.rejects(pool.query("SELECT public.poc_estado_envio_cota('[]','invalida')"), { code: '42501' })

  const region = await write('regionais', geral, { nome: 'Unidade de cota', tipo: 'regional', slug: `cota-${suffix}` })
  const noQuota = await write('regionais', geral, { nome: 'Unidade sem alocação', tipo: 'regional', slug: `sem-cota-${suffix}` })
  const zeroQuota = await write('regionais', geral, { nome: 'Unidade com cota zero', tipo: 'regional', slug: `cota-zero-${suffix}` })
  const email = `cotas-${suffix}@example.invalid`
  const account = await write('users', geral, { nome: 'Regional de teste', email, password, perfil: 'regional', regional: region.id })
  const regional = await login(email)
  const usage = async (who: Session) => json<{ regime: string; logico: QuotaUsage[] }>(await api('midias/consumo', who))
  const sourcePhoto = await ready(df2, 'cota-diretoria.png', await sharp({
    create: { width: 57, height: 33, channels: 3, background: 'purple' },
  }).png().toBuffer())
  const member = await write('membros', df, { titulo: 'Membro para cota', patente: 2, ordem: 0, fotoMidia: sourcePhoto.id })
  const before = await usage(geral)
  const global = 512 * MiB
  const firstCommitment = before.logico.find(row => row.regional === null)!.comprometidos
  const distribution = {
    global, nacional: firstCommitment + 1000,
    unidades: before.logico.filter(row => row.regional !== null && row.regional !== noQuota.id)
      .map(row => ({ unidade: row.regional!, bytes: row.regional === zeroQuota.id ? 0 : row.comprometidos + 1000 })),
  }
  const revise = (revision: string, data: object) => api(quotas, geral, 'PUT', data, match(revision))
  for (const change of [
    { ...distribution, global: 1 },
    { ...distribution, nacional: 256 * MiB + 1 },
    { ...distribution, unidades: [{ unidade: region.id, bytes: 10 }, { unidade: region.id, bytes: 10 }] },
    { ...distribution, unidades: [{ unidade: 2147483647, bytes: 10 }] },
  ]) await status(await revise(first.cotas.revisao, change), [400,409])
  await status(await revise(first.cotas.revisao, { ...distribution, nacional: -1 }), [400])
  await status(await revise(first.cotas.revisao, { ...distribution, tetoGlobal: global }), [400])
  const validated = await json<{ valida: boolean; revisao: string }>(
    await api(quotas + '/validar', geral, 'POST', distribution, match(first.cotas.revisao)))
  assert.deepEqual(validated, { valida: true, revisao: '1' })
  assert.equal((await readSettings()).cotas.regime, 'compartilhado')
  let policy = await json<QuotaPolicy>(await revise('1', distribution))
  assert.equal(policy.regime, 'distribuido')
  await status(await revise('1', distribution), [409])
  const absent = (await usage(geral)).logico.find(row => row.regional === noQuota.id)!
  assert.equal(absent.cota, 0)
  assert.equal(absent.percentual, null)
  assert.equal(absent.disponivel, 0)
  const zero = (await usage(geral)).logico.find(row => row.regional === zeroQuota.id)!
  assert.equal(zero.cota, 0)
  assert.equal(zero.percentual, null)
  await status(await api('midias/reserva', geral, 'POST', { tipo: 'imagem', arquivo: 'sem-cota.png', tamanho: 1, regional: noQuota.id }), [409])

  const reserveRequest = (tamanho: number) => api('midias/reserva', regional, 'POST', { tipo: 'imagem', tamanho, arquivo: 'cota.png' })
  const contenders = await Promise.all([reserveRequest(600), reserveRequest(600)])
  assert.deepEqual(contenders.map(response => response.status).sort(), [201,409])
  const firstReservation = await json<Stored>(contenders.find(response => response.ok)!, 201)
  await status(await api(`midias/${firstReservation.uuid}/cancelar-reserva`, regional, 'POST'), [200])
  const lower = { ...distribution, unidades: distribution.unidades.map(row => row.unidade === region.id ? { ...row, bytes: 500 } : row) }
  const [pending, budget] = await Promise.all([reserveRequest(600), revise(policy.revisao, lower)])
  assert.ok((pending.status === 201 && budget.status === 409) || (pending.status === 409 && budget.status === 200))
  if (pending.ok) {
    const reserved = await json<Stored>(pending, 201)
    await status(await api(`midias/${reserved.uuid}/cancelar-reserva`, regional, 'POST'), [200])
  } else {
    policy = await json<QuotaPolicy>(budget)
    policy = await json<QuotaPolicy>(await revise(policy.revisao, distribution))
  }

  const accepted = await reserve(regional, 'confirmado.png', png.length)
  const lowered = { ...distribution, unidades: distribution.unidades.map(row => row.unidade === region.id ? { ...row, bytes: png.length - 1 } : row) }
  const [sent, refused] = await Promise.all([
    api(`midias/${accepted.uuid}/envio`, regional, 'PUT', png), revise(policy.revisao, lowered),
  ])
  await status(sent, [202])
  await status(refused, [409])
  const second = await reserve(regional, 'recebido.png', png.length)
  await upload(regional, second, png)
  const firstObject = await mediaIdentity(pool, originalKey(accepted.uuid))
  assert.equal(firstObject.id, (await mediaIdentity(pool, originalKey(second.uuid))).id)
  assert.equal((await usage(regional)).logico[0].utilizados, 2 * png.length)

  const unresolved = await reserve(regional, 'inconcluso.png', 150)
  const connection = await pool.connect()
  try {
    await connection.query('BEGIN')
    await connection.query("UPDATE midias SET fase='recebendo' WHERE id=$1", [unresolved.id])
    assert.equal(await markUpload(connection, account.id, unresolved.id, randomUUID(), 'iniciar'), true)
    await connection.query('COMMIT')
  } finally {
    await connection.query('ROLLBACK')
    connection.release()
  }
  await pool.query("UPDATE midias SET expira=clock_timestamp()-interval '1 second' WHERE id=$1", [unresolved.id])
  await assert.rejects(pool.query("UPDATE midias SET fase='pendente',digest=repeat('0',64) WHERE id=$1", [unresolved.id]), { code: 'P0409' })
  await pool.query("UPDATE midias SET fase='falhou' WHERE id=$1", [unresolved.id])
  const held = (await usage(regional)).logico[0]
  assert.equal(held.comprometidos, 2 * png.length + 150)
  assert.equal(held.inconclusos, 150)
  assert.equal(held.medicao, 'incompleta')
  await status(await reserveRequest(held.disponivel + 1), [409])
  await assert.rejects(pool.query(`
    INSERT INTO midias (uuid,arquivo,tipo,tamanho,regional_id,operador,fase,expira)
    VALUES ($1,'teste.png','imagem',$2,$3,$4,'reservada',now()+interval '1 minute')
  `, [randomUUID(), held.disponivel + 1, region.id, account.id]), { code: 'P0409' })
  const beforeReuse = (await usage(geral)).logico.find(item => item.regional === null)!.comprometidos
  const shrinkNational = { ...distribution, nacional: beforeReuse }
  const [copied, reduced] = await Promise.all([
    api(`midias/${sourcePhoto.uuid}/reaproveitar-diretoria`, geral, 'POST', { membro: member.id }),
    revise(policy.revisao, shrinkNational),
  ])
  assert.ok((copied.status === 201 && reduced.status === 409) || (copied.status === 409 && reduced.status === 200))
  if (copied.ok) {
    const { id } = await json<{ id: number }>(copied, 201)
    const { rows: [national] } = await pool.query('SELECT uuid FROM midias WHERE id=$1', [id])
    assert.equal((await mediaIdentity(pool, originalKey(national.uuid))).id, (await mediaIdentity(pool, originalKey(sourcePhoto.uuid))).id)
    assert.ok((await usage(geral)).logico.find(item => item.regional === null)!.comprometidos > beforeReuse)
  }
  await write(`regionais/${region.id}`, geral, { ativo: false }, true)
  await status(await api('midias/consumo', regional), [401,403])
  const inactive = (await usage(geral)).logico.find(row => row.regional === region.id)!
  assert.equal(inactive.ativa, false)
  assert.equal(inactive.comprometidos, held.comprometidos)
  const { rows: audits } = await pool.query(`
    SELECT anterior,novo,operador,correlacao FROM poc_audit WHERE entidade='configuracoes' AND operacao='alterar_cotas' ORDER BY instante
  `)
  assert.equal(audits[0].anterior.regime, 'compartilhado')
  assert.equal(audits[0].novo.regime, 'distribuido')
  assert.equal(audits[0].novo.perfil, 'geral')
  assert.ok(audits[0].operador && audits[0].correlacao)
  const otherSession = await login(process.env.POC_ADMIN_EMAIL!, process.env.POC_ADMIN_PASSWORD!)
  await status(await api('users/logout', otherSession, 'POST'), [200])
  await status(await api('configuracoes', otherSession), [401,403])
  await status(await api(quotas, otherSession, 'PUT', distribution, match(policy.revisao)), [401,403])
})
