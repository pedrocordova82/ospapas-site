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
import { confirmVersion, fileProof, workerAudit, type MediaFiles } from './versions.ts'
import type { DatabaseClient } from '../security/database.ts'
import { derivativeRecipe, extractPoster, HEVCUnavailable, optimizeImage, optimizeVideo } from './processing.ts'
import { fetchMediaFile, requireMatchingBytes, revalidateObjects, storeMediaFile } from './objects.ts'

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

async function processJob(client: DatabaseClient, row: Media, dir: string) {
  const started = performance.now()
  const metrics = { ffmpegRssKiB: 0 }
  const source = join(dir, 'entrada')
  const posterOnly = row.tipo === 'video' && row.segundo !== null && row.versao_atual !== null
  const original = posterOnly ? join(dir, 'original') : source
  const origin = { chave: originalKey(row.uuid), sha256: row.digest!, tamanho: Number(row.tamanho) }
  const identity = await fetchMediaFile(client, origin.chave, original, origin.tamanho, origin)
  const actual = await fileProof(origin.chave, original)
  await requireMatchingBytes(identity, origin, actual.tamanho, actual.sha256)
  if (!identity) {
    await storeMediaFile(client, { id: row.id, scope: row.regional_id, actor: row.operador_processamento!,
      proof: origin, file: original, mime: row.mime!, recipe: 'origem', operation: 'processar' })
  }
  const storeVerified = async (kind: 'otimizado' | 'miniatura' | 'poster', file: string, mime: string) => {
    const key = derivativeKey(row, kind)
    const proof = await fileProof(key, file)
    await storeMediaFile(client, { id: row.id, scope: row.regional_id, actor: row.operador_processamento!,
      proof, file, mime, recipe: kind === 'poster' ? derivativeRecipe('poster', Number(row.segundo ?? 0))
        : derivativeRecipe(kind === 'miniatura' ? 'miniatura' : row.tipo === 'imagem' ? 'imagem' : 'video'), operation: 'processar' })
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
      const pinned = await fetchMediaFile(client, optimized.chave, source, optimized.tamanho, optimized)
      const contents = await fileProof(optimized.chave, source)
      await requireMatchingBytes(pinned, optimized, contents.tamanho, contents.sha256)
    } else {
      const result = await optimizeVideo(source, dir, metrics)
      video = result.optimized
      width = result.width
      height = result.height
      duration = result.duration
      remux = result.canCopy
      optimized = await storeVerified('otimizado', video, 'video/mp4')
    }
    const image = await extractPoster(video, dir, Number(row.segundo ?? 0), metrics, posterOnly ? undefined : duration ?? undefined)
    const poster = await storeVerified('poster', image, 'image/webp')
    files = { origem: origin, otimizado: optimized, miniatura: poster, poster }
    outputBytes = (await stat(video)).size
    previewBytes = (await stat(image)).size
  }
  return {
    files, width, height, duration,
    measures: {
      tipo: row.tipo, modo: posterOnly ? 'poster' : remux ? 'remux' : 'otimizacao',
      entrada: origin.tamanho, saida: outputBytes, previa: previewBytes, width, height, duration,
      temporariosBytes: (await Promise.all((await readdir(dir)).map(name => stat(join(dir, name)))))
        .reduce((total, file) => total + file.size, 0),
      validacao: 'aprovada',
      ms: Math.round(performance.now() - started), rssWorkerKiB: process.resourceUsage().maxRSS,
      ...metrics,
    },
  }
}

export async function workOnce(payload: Payload, beforeConfirm?: () => Promise<void>) {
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
    // Trave o lote antes de o primeiro gatilho adquirir a capacidade.
    await client.query(`
      UPDATE midias SET fase = 'falhou', erro = 'expirado'
      WHERE id = ANY(ARRAY(
        SELECT id FROM midias WHERE fase IN ('reservada','recebendo') AND expira <= now()
        ORDER BY id FOR UPDATE SKIP LOCKED
      ))
    `)
    // Sem autorização de coleta física, conservar objetos de tentativas interrompidas para reconciliação.
    await client.query(`
      UPDATE midias SET fase = CASE WHEN tentativa >= $1 THEN 'falhou'::enum_midias_fase
        ELSE 'pendente'::enum_midias_fase END,
        erro = CASE WHEN tentativa >= $1 THEN 'limite' END, expira = null
      WHERE fase = 'processando' AND expira <= now() AND (tentativa >= $1 OR NOT ${processingAuthority})
    `, [limits.attempts])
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
    const dir = await mkdtemp(join(root, 'tentativa-'))
    let result: Awaited<ReturnType<typeof processJob>>
    try {
      result = await processJob(client, row, dir)
    } catch (error) {
      const failure = error instanceof HEVCUnavailable ? 'formato_hevc' : 'processamento'
      console.warn(JSON.stringify({ tipo: row.tipo, validacao: 'recusada', erro: failure }))
      await client.query('BEGIN')
      try {
        await workerAudit(client, row.operador_processamento, publicationEnvironment())
        const permitted = await lockProcessingAuthority(client, row)
        await client.query(`
          UPDATE midias SET fase = CASE WHEN NOT $3 AND tentativa < $4 THEN 'pendente'::enum_midias_fase
            ELSE 'falhou'::enum_midias_fase END,
            erro = CASE WHEN $3 THEN $5::text WHEN tentativa >= $4 THEN 'limite' END,
            expira = null, updated_at = now()
          WHERE id = $1 AND fase = 'processando' AND tentativa = $2
        `, [row.id, row.tentativa, permitted, limits.attempts, failure])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
      return
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
    await beforeConfirm?.()
    let finished = false
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    try {
      await assertOperational(client)
      if (await lockProcessingAuthority(client, row)) {
        await workerAudit(client, row.operador_processamento, publicationEnvironment())
        let valid = false
        try {
          await revalidateObjects(client, Object.values(result.files))
          valid = true
        } catch {
          // A detecção física já persistiu a evidência, quando comprovada.
        }
        if (valid) {
          finished = Boolean(await confirmVersion(client, row, 'processar', {
            arquivos: result.files, largura: result.width, altura: result.height, duracao: result.duration, tentativa: row.tentativa,
          }))
        }
        if (!valid) await client.query(`
          UPDATE midias SET fase='falhou',erro='processamento',expira=null
          WHERE id=$1 AND fase='processando' AND tentativa=$2 AND geracao_divulgacao=$3
        `, [row.id, row.tentativa, row.geracao_divulgacao])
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
    if (!finished) return
    console.info(JSON.stringify(result.measures))
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock(502012)')
    } finally {
      client.release()
    }
  }
}
