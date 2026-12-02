import { lockProcessingAuthority, processingAuthority } from './authorization.ts'
import { publicationEnvironment } from '../publication/store.ts'
import { securitySuspended } from '../security/coordination.ts'
import { assertOperational, requireDirectConnection } from '../security/database.ts'
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import sharp from 'sharp'
import type { Payload } from 'payload'
import { derivativeKey, limits, mediaPool, originalKey, temporaryRoot, type Media } from './model.ts'
import { confirmVersion, fileProof, retainedMediaKey, verifyFile, workerAudit, type MediaFiles } from './versions.ts'
import type { DatabaseClient } from '../security/database.ts'
import { extractPoster, optimizeImage, optimizeVideo, verifyOriginal } from './processing.ts'
import { fetchFile, removeObject, storeFile } from './storage.ts'

async function cleanOldUploads() {
  const root = temporaryRoot('envios')
  await mkdir(root, { recursive: true, mode: 0o700 })
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('envio-')) continue
    const path = join(root, entry.name)
    const info = await stat(path).catch(() => undefined)
    if (info && Date.now() - info.mtimeMs > 10 * 60_000) await rm(path, { recursive: true, force: true })
  }
}

async function removeUncommitted(client: DatabaseClient, row: Media) {
  for (const kind of ['otimizado', 'miniatura', 'poster']) {
    const key = derivativeKey(row, kind)
    if (!await retainedMediaKey(client, key)) await removeObject(key).catch(() => undefined)
  }
}

async function processJob(client: DatabaseClient, row: Media, dir: string) {
  const started = performance.now()
  const metrics = { ffmpegRssKiB: 0 }
  const source = join(dir, 'entrada')
  const posterOnly = row.tipo === 'video' && row.segundo !== null && row.versao_atual !== null
  const original = posterOnly ? join(dir, 'original') : source
  await fetchFile(originalKey(row.uuid), original, Number(row.tamanho))
  await verifyOriginal(row, original)
  const origin = { chave: originalKey(row.uuid), sha256: row.digest!, tamanho: Number(row.tamanho) }
  const storeVerified = async (kind: string, file: string, mime: string) => {
    const key = derivativeKey(row, kind)
    const proof = await fileProof(key, file)
    await storeFile(key, file, mime)
    const received = join(dir, 'verificado-' + kind)
    await fetchFile(key, received, proof.tamanho)
    await verifyFile(received, proof)
    return proof
  }
  let files: MediaFiles
  let width: number | null = Number(row.largura) || null
  let height: number | null = Number(row.altura) || null
  let duration: number | null = Number(row.duracao) || null
  let outputBytes = 0
  let previewBytes = 0
  let remux = false
  if (row.tipo === 'imagem') {
    const result = await optimizeImage(source, dir)
    files = {
      origem: origin,
      otimizado: await storeVerified('otimizado', result.optimized, 'image/webp'),
      miniatura: await storeVerified('miniatura', result.thumbnail, 'image/webp'),
    }
    width = result.width
    height = result.height
    outputBytes = (await stat(result.optimized)).size
    previewBytes = (await stat(result.thumbnail)).size
  } else {
    let video = source
    let optimized: MediaFiles['otimizado']
    if (posterOnly) {
      const { rows: [previous] } = await client.query<{ arquivos: MediaFiles }>(
        'SELECT arquivos FROM midias_versoes WHERE id = $1 AND midia_id = $2', [row.versao_atual, row.id],
      )
      if (!previous || previous.arquivos.otimizado.chave !== row.otimizado) throw new Error('Derivado anterior incompatível.')
      optimized = previous.arquivos.otimizado
      await fetchFile(optimized.chave, source, optimized.tamanho)
      await verifyFile(source, optimized)
    } else {
      const result = await optimizeVideo(source, dir, metrics)
      video = result.optimized
      width = result.width
      height = result.height
      duration = result.duration
      remux = result.canCopy
      optimized = await storeVerified('otimizado', video, 'video/mp4')
    }
    const image = await extractPoster(video, dir, Number(row.segundo ?? 0), metrics)
    const poster = await storeVerified('poster', image, 'image/webp')
    files = { origem: origin, otimizado: optimized, miniatura: poster, poster }
    outputBytes = (await stat(video)).size
    previewBytes = (await stat(image)).size
  }
  return {
    files, width, height, duration,
    measures: {
      tipo: row.tipo, modo: posterOnly ? 'poster' : remux ? 'remux' : 'otimizacao',
      entrada: (await stat(source)).size, saida: outputBytes, previa: previewBytes,
      ms: Math.round(performance.now() - started), rssWorkerKiB: process.resourceUsage().maxRSS,
      ...metrics,
    },
  }
}

export async function workOnce(payload: Payload) {
  requireDirectConnection()
  const client = await mediaPool(payload).connect()
  let locked = false
  try {
    const { rows: [lock] } = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock(502012) AS acquired')
    locked = lock.acquired
    if (!locked) return
    await assertOperational(client)
    if (await securitySuspended(client, publicationEnvironment())) return
    sharp.concurrency(1)
    sharp.cache({ memory: 32, files: 0, items: 10 })
    const root = temporaryRoot('worker')
    await cleanOldUploads()
    await mkdir(root, { recursive: true, mode: 0o700 })
    for (const abandoned of await readdir(root)) {
      await rm(join(root, abandoned), { force: true, recursive: true })
    }
    await client.query(`
      UPDATE midias SET fase = 'falhou', erro = 'expirado'
      WHERE fase IN ('reservada','recebendo') AND expira <= now()
    `)
    const { rows: abandoned } = await client.query<{ id: number; uuid: string }>(`
      SELECT id, uuid FROM midias WHERE fase = 'falhou' AND digest IS NULL
        AND erro IN ('envio','expirado') ORDER BY id LIMIT 20
    `)
    for (const row of abandoned) {
      try {
        const key = originalKey(row.uuid)
        if (await retainedMediaKey(client, key)) continue
        await removeObject(key)
        await client.query("UPDATE midias SET erro = erro || '-limpo' WHERE id = $1 AND digest IS NULL", [row.id])
      } catch {
        continue
      }
    }
    const { rows: interrupted } = await client.query<Media>(`
      UPDATE midias SET fase = CASE WHEN tentativa >= $1 THEN 'falhou'::enum_midias_fase
        ELSE 'pendente'::enum_midias_fase END,
        erro = CASE WHEN tentativa >= $1 THEN 'limite' END, expira = null
      WHERE fase = 'processando' AND expira <= now() AND (tentativa >= $1 OR NOT ${processingAuthority})
      RETURNING *
    `, [limits.attempts])
    for (const row of interrupted) await removeUncommitted(client, row)
    const { rows: [row] } = await client.query<Media & { anterior: string }>(`
      WITH next AS (
        SELECT id, fase AS anterior FROM midias
        WHERE (fase = 'pendente' OR (fase = 'processando' AND expira <= now()))
          AND digest IS NOT NULL AND tentativa < $1 AND ${processingAuthority}
          AND NOT EXISTS (SELECT FROM poc_security_intents WHERE ambiente = $2 AND estado = 'pendente')
          AND (regional_id IS NULL OR EXISTS (
            SELECT FROM regionais WHERE id = midias.regional_id AND ativo
          ))
        ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE midias SET fase = 'processando', tentativa = tentativa + 1, expira = now() + interval '4 minutes',
        operador_processamento = coalesce(operador_processamento, operador::integer)
      FROM next WHERE midias.id = next.id RETURNING midias.*, next.anterior
    `, [limits.attempts, publicationEnvironment()])
    if (!row) return
    if (row.anterior === 'processando') await removeUncommitted(client, { ...row, tentativa: Number(row.tentativa) - 1 })
    const dir = await mkdtemp(join(root, 'tentativa-'))
    let result: Awaited<ReturnType<typeof processJob>>
    try {
      result = await processJob(client, row, dir)
    } catch {
      await removeUncommitted(client, row)
      await client.query('BEGIN')
      try {
        await workerAudit(client, row.operador_processamento, publicationEnvironment())
        await client.query(`
          UPDATE midias SET fase = 'falhou', erro = 'processamento', updated_at = now()
          WHERE id = $1 AND fase = 'processando' AND tentativa = $2
        `, [row.id, row.tentativa])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
      return
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
    let finished = false
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    try {
      await assertOperational(client)
      if (await lockProcessingAuthority(client, row)) {
        await workerAudit(client, row.operador_processamento, publicationEnvironment())
        finished = Boolean(await confirmVersion(client, row, 'processar', {
          arquivos: result.files, largura: result.width, altura: result.height, duracao: result.duration, tentativa: row.tentativa,
        }))
      } else {
        await client.query(`
          UPDATE midias SET fase = CASE WHEN tentativa < $3 THEN 'pendente'::enum_midias_fase
            ELSE 'falhou'::enum_midias_fase END, expira = null,
            erro = CASE WHEN tentativa < $3 THEN null ELSE 'limite' END, updated_at = now()
          WHERE id = $1 AND fase = 'processando' AND tentativa = $2
        `, [row.id, row.tentativa, limits.attempts])
      }
      await client.query('COMMIT')
    } catch (error) {
      // Em commit incerto, manter objetos para que uma referência confirmada não seja apagada.
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    }
    if (!finished) {
      await removeUncommitted(client, row)
      return
    }
    console.info(JSON.stringify(result.measures))
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock(502012)')
    } finally {
      client.release()
    }
  }
}
