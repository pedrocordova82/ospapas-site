import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import type { DatabaseClient } from '../security/database.ts'
import { limits, originalKey, type Media } from './model.ts'
import { hashFile, validateVideoDerivative, verifyOriginal } from './processing.ts'
import { fetchFile } from './storage.ts'
import { detectMedia } from './ingest.ts'

export type FileProof = { chave: string; sha256: string; tamanho: number }
export type MediaFiles = { origem: FileProof; otimizado: FileProof; miniatura: FileProof; poster?: FileProof }

export async function fileProof(chave: string, file: string): Promise<FileProof> {
  return { chave, sha256: await hashFile(file), tamanho: (await stat(file)).size }
}

export async function verifyFile(file: string, proof: FileProof) {
  if ((await stat(file)).size !== proof.tamanho || await hashFile(file) !== proof.sha256) {
    throw new Error('Arquivo incompatível com a versão de mídia.')
  }
}

export async function confirmVersion(
  client: DatabaseClient, media: Pick<Media, 'id' | 'geracao_divulgacao'>, mode: 'processar' | 'poster' | 'reconciliar',
  data: { arquivos?: MediaFiles; largura?: number | null; altura?: number | null; duracao?: number | null;
    posterior?: number | null; posterVersao?: string | null; tentativa?: number },
) {
  const { rows: [result] } = await client.query<{ id: string | null }>(
    'SELECT public.poc_confirmar_versao_midia($1, $2, $3, $4) AS id',
    [media.id, mode, media.geracao_divulgacao, data],
  )
  return result.id
}

export async function workerAudit(client: DatabaseClient, operator: number | null, environment: string) {
  await client.query(`SELECT set_config('poc.operador',$1,true), set_config('poc.ambiente',$2,true),
    set_config('poc.correlacao',$3,true)`, [String(operator ?? ''), environment, randomUUID()])
}

export async function retainedMediaKey(client: DatabaseClient, key: string) {
  const result = await client.query(`SELECT 1 FROM midias_versoes v WHERE
    v.arquivos->'origem'->>'chave' = $1 OR v.arquivos->'otimizado'->>'chave' = $1
    OR v.arquivos->'miniatura'->>'chave' = $1 OR v.arquivos->'poster'->>'chave' = $1 LIMIT 1`, [key])
  return Boolean(result.rowCount)
}

export async function verifyStoredFiles(files: MediaFiles) {
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-midia-integridade-'))
  try {
    const unique = new Map(Object.values(files).map(proof => [proof.chave, proof]))
    let index = 0
    for (const proof of unique.values()) {
      const local = join(dir, String(index++))
      await fetchFile(proof.chave, local, proof.tamanho)
      await verifyFile(local, proof)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function legacyFiles(row: Media) {
  if (!row.origem || row.origem !== originalKey(row.uuid) || !row.otimizado || !row.miniatura ||
      (row.tipo === 'video' && !row.poster)) throw new Error('Referências legadas incompletas.')
  const escaped = row.uuid.replaceAll('-', '\\-')
  const derivative = (key: string, kind: string) => new RegExp(`^privado/derivados/${escaped}/[1-9][0-9]*/${kind}$`).test(key)
  if (!/^[0-9a-f-]{36}$/.test(row.uuid) || !derivative(row.otimizado, 'otimizado') ||
      !derivative(row.miniatura, row.tipo === 'video' ? 'poster' : 'miniatura') ||
      (row.poster && !derivative(row.poster, 'poster'))) throw new Error('Referências legadas incompatíveis.')
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-midia-legada-'))
  try {
    const fetch = async (key: string, name: string, max: number) => {
      const local = join(dir, name)
      await fetchFile(key, local, max)
      return local
    }
    const original = await fetch(row.origem, 'original', limits[row.tipo])
    await verifyOriginal(row, original)
    const mime = await detectMedia(original)
    if (mime !== row.mime || !mime.startsWith(row.tipo === 'imagem' ? 'image/' : 'video/')) throw new Error('Original incompatível.')
    const optimized = await fetch(row.otimizado, 'otimizado', limits[row.tipo])
    const thumbnail = await fetch(row.miniatura, 'miniatura', limits.imagem)
    const image = async (local: string, max: number) => {
      const input = sharp(local, { limitInputPixels: limits.imagePixels, failOn: 'warning' })
      const meta = await input.metadata()
      if (meta.format !== 'webp' || (meta.pages ?? 1) !== 1 || Math.max(meta.width, meta.height) > max) throw new Error('Derivado incompatível.')
      await input.stats()
      return meta
    }
    let descriptor: { width: number; height: number; duration?: number }
    let poster: FileProof | undefined
    if (row.tipo === 'video') {
      descriptor = await validateVideoDerivative(optimized)
      const local = row.poster === row.miniatura ? thumbnail : await fetch(row.poster!, 'poster', limits.imagem)
      await image(local, 640)
      poster = await fileProof(row.poster!, local)
    } else {
      descriptor = await image(optimized, 1920)
    }
    await image(thumbnail, row.tipo === 'video' ? 640 : 320)
    if (descriptor.width !== Number(row.largura) || descriptor.height !== Number(row.altura) ||
        (descriptor.duration ?? null) !== (row.duracao == null ? null : Number(row.duracao))) throw new Error('Metadados legados incompatíveis.')
    return {
      origem: { chave: row.origem, sha256: row.digest!, tamanho: Number(row.tamanho) },
      otimizado: await fileProof(row.otimizado, optimized),
      miniatura: await fileProof(row.miniatura, thumbnail),
      ...(poster ? { poster } : {}),
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
