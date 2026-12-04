import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { applicationEnvironment, publicationNamespace } from '../config.ts'
import { limits, MiB, type Media } from './model.ts'

type Metrics = { ffmpegRssKiB: number }
type Stream = {
  index: number
  codec_type: string
  codec_name: string
  width?: number
  height?: number
  avg_frame_rate?: string
  pix_fmt?: string
  sample_aspect_ratio?: string
  time_base: string
  start_pts?: number
  duration_ts?: number
  sample_rate?: string
  color_transfer?: string
  color_primaries?: string
  color_space?: string
  tags?: Record<string, string>
  disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number; side_data_type?: string; displaymatrix?: string }[]
}
type Probe = { streams: Stream[]; format: { duration: string; tags?: Record<string, string> } }

export const limitsVideo = { axis: 4096, area: 4096 * 2160, fps: 60 }
const recipes = {
  imagem: { axis: 1920, quality: 80, effort: 4 },
  miniatura: { axis: 320, quality: 76, effort: 3 },
  video: { long: 1920, short: 1080, crf: 23, preset: 'fast', maxrate: '5M', buffer: '10M', audio: '96k' },
  poster: { axis: 640, quality: 80, effort: 4 },
} as const

export function derivativeRecipe(kind: 'imagem' | 'miniatura' | 'video' | 'poster', parameters?: number) {
  return `${kind}:${kind === 'video' ? 'v3' : 'v2'}:${JSON.stringify([recipes[kind], parameters ?? null])}`
}

export class HEVCUnavailable extends Error {
  constructor() { super('HEVC indisponível. Envie um vídeo H.264.') }
}

export function experimentalHEVC() {
  return process.env.POC_MEDIA_HEVC === '1' && applicationEnvironment() === 'dev' && publicationNamespace() === 'dev'
}

function tool(binary: string, args: string[], metrics: Metrics) {
  return new Promise<string>((resolve, reject) => {
    const process = execFile(binary, args, { timeout: 75_000, killSignal: 'SIGKILL', maxBuffer: MiB }, (error, stdout) => {
      clearInterval(poller)
      if (error) reject(new Error('Ferramenta de mídia recusou o arquivo ou excedeu o limite.'))
      else resolve(stdout)
    })
    const poller = setInterval(() => {
      if (!process.pid) return
      try {
        const rss = readFileSync(`/proc/${process.pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)/m)?.[1]
        if (rss) metrics.ffmpegRssKiB = Math.max(metrics.ffmpegRssKiB, Number(rss))
      } catch {
        return
      }
    }, 25)
    poller.unref()
  })
}

const input = (file: string) => [
  '-err_detect', 'explode',
  '-protocol_whitelist', 'file', '-max_alloc', String(96 * MiB),
  '-threads', '2', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', file,
]
const ffmpeg = (args: string[], metrics: Metrics) => tool(process.env.POC_FFMPEG ?? 'ffmpeg', [
  '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror', '-filter_threads', '1', ...args,
], metrics)

export async function hashFile(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export async function verifyOriginal(row: Media, file: string) {
  if ((await stat(file)).size !== Number(row.tamanho) || await hashFile(file) !== row.digest) {
    throw new Error('O conteúdo original diverge da reserva.')
  }
}

const locations = /location|gps|latitude|longitude/i
const sensitive = (tags: Stream['tags']) => Object.keys(tags ?? {}).some(key => locations.test(key))
const probeArgs = (file: string) => [
  '-v', 'error', '-protocol_whitelist', 'file', '-max_alloc', String(96 * MiB),
  '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0',
  file,
]

async function probe(file: string, metrics: Metrics) {
  const raw = await tool(process.env.POC_FFPROBE ?? 'ffprobe', [
    '-show_format', '-show_streams', '-of', 'json', ...probeArgs(file),
  ], metrics)
  const { streams, format } = JSON.parse(raw) as Probe
  const [video, ...extraVideo] = streams.filter(stream => stream.codec_type === 'video')
  const [audio, ...extraAudio] = streams.filter(stream => stream.codec_type === 'audio')
  const duration = Number(format.duration)
  const [frames, seconds] = (video?.avg_frame_rate ?? '').split('/').map(Number)
  const fps = frames / seconds
  if (!video?.width || !video.height || extraVideo.length || extraAudio.length || video.disposition?.attached_pic ||
      !Number.isFinite(duration) || duration <= 0 || duration > limits.videoSeconds ||
      Math.max(video.width, video.height) > limitsVideo.axis || video.width * video.height > limitsVideo.area ||
      !Number.isFinite(fps) || fps <= 0 || fps > limitsVideo.fps) {
    throw new Error('Vídeo fora dos limites experimentais.')
  }
  const [pixels, display] = (!video.sample_aspect_ratio || video.sample_aspect_ratio === 'N/A' ||
    video.sample_aspect_ratio === '0:1' ? '1:1' : video.sample_aspect_ratio).split(':').map(Number)
  const sar = pixels / display
  const rotation = video.side_data_list?.find(side => side.rotation != null)
  const angle = rotation?.rotation ?? 0
  const matrix = rotation?.displaymatrix?.trim().split('\n').flatMap(line =>
    line.slice(line.indexOf(':') + 1).trim().split(/\s+/).map(Number))
  if (!Number.isFinite(sar) || sar < 1 / 16 || sar > 16 || !Number.isInteger(angle / 90) ||
      (matrix?.length === 9 && (matrix[0] * matrix[4] - matrix[1] * matrix[3] !== 65536 ** 2 ||
        matrix[0] ** 2 + matrix[1] ** 2 !== 65536 ** 2 || matrix[3] ** 2 + matrix[4] ** 2 !== 65536 ** 2 ||
        matrix[2] || matrix[5] || matrix[6] || matrix[7] || matrix[8] !== 1073741824))) {
    throw new Error('Proporção ou orientação de vídeo incompatível.')
  }
  if (['smpte2084', 'arib-std-b67', 'smpte428'].includes(video.color_transfer ?? '') ||
      video.color_primaries === 'bt2020' || video.color_space?.startsWith('bt2020') ||
      video.side_data_list?.some(side => /dovi|dolby|mastering display|content light|hdr/i.test(side.side_data_type ?? '')) ||
      !/^(?:yuvj?420p|yuvj?422p|yuvj?444p|nv12|rgb24|bgr24|gbrp)$/.test(video.pix_fmt ?? '')) {
    throw new Error('Vídeo HDR ou perfil de cor fora do recorte experimental.')
  }
  const rotated = Math.abs(angle % 180) === 90
  const width = video.width
  const height = video.height
  return {
    video, audio, duration, width, height, sar, angle, streams,
    displayWidth: rotated ? height : width * sar,
    displayHeight: rotated ? width * sar : height,
    sensitive: sensitive(format.tags) || streams.some(stream => sensitive(stream.tags)),
  }
}

const sharpInput = (file: string) => sharp(file, { limitInputPixels: limits.imagePixels, failOn: 'warning' })

async function validateImage(file: string, axis: number, expected?: { width: number; height: number }) {
  const image = sharpInput(file)
  const meta = await image.metadata()
  if (meta.format !== 'webp' || meta.space !== 'srgb' || (meta.pages ?? 1) !== 1 ||
      Math.max(meta.width, meta.height) > axis || meta.exif || meta.xmp || meta.iptc || meta.icc ||
      (expected && (expected.width !== meta.width || expected.height !== meta.height))) {
    throw new Error('Derivado de imagem incompatível.')
  }
  await image.stats()
}

export async function optimizeImage(file: string, dir: string) {
  const optimized = join(dir, 'otimizado.webp')
  const thumbnail = join(dir, 'miniatura.webp')
  if ((await stat(file)).size > limits.imagem) throw new Error('Imagem fora dos limites experimentais.')
  const meta = await sharpInput(file).metadata()
  if (!meta.format || !['jpeg', 'png', 'webp'].includes(meta.format) || (meta.pages ?? 1) !== 1) {
    throw new Error('Formato de imagem indisponível. Use JPEG, PNG ou WebP estático.')
  }
  const resize = { fit: 'inside', withoutEnlargement: true } as const
  const image = recipes.imagem
  const preview = recipes.miniatura
  const { width, height } = await sharpInput(file).autoOrient().toColourspace('srgb')
    .resize(image.axis, image.axis, resize).webp({ quality: image.quality, effort: image.effort }).toFile(optimized)
  const small = await sharpInput(optimized)
    .resize(preview.axis, preview.axis, resize).webp({ quality: preview.quality, effort: preview.effort }).toFile(thumbnail)
  await validateImage(optimized, image.axis, { width, height })
  await validateImage(thumbnail, preview.axis, small)
  return { optimized, thumbnail, width, height }
}

const { long, short, crf, preset, maxrate, buffer, audio: bitrate } = recipes.video
const within1080 = (width: number, height: number) =>
  Math.max(width, height) <= long && Math.min(width, height) <= short

function displaySize(width: number, height: number) {
  const factor = Math.min(1, long / Math.max(width, height), short / Math.min(width, height))
  const even = (value: number) => Math.floor(value * factor / 2) * 2
  const size = [even(width), even(height)] as const
  if (Math.min(...size) < 2 || Math.abs(size[0] * height / (size[1] * width) - 1) > 0.02) {
    throw new Error('Dimensões de exibição incompatíveis.')
  }
  return size
}

async function faststart(file: string, size: number) {
  const source = await open(file, 'r')
  const box = Buffer.alloc(16)
  try {
    let metadata = false
    let media = false
    for (let offset = 0, boxes = 0; offset < size;) {
      if (++boxes > 1024) return false
      if ((await source.read(box, 0, Math.min(16, size - offset), offset)).bytesRead < 8) return false
      let length = box.readUInt32BE(0)
      const kind = box.toString('ascii', 4, 8)
      if (length === 1) {
        if (size - offset < 16) return false
        length = Number(box.readBigUInt64BE(8))
        if (length < 16) return false
      }
      if (length < 8 || length > size - offset || kind === 'moof') return false
      if (kind === 'moov') metadata = true
      if (kind === 'mdat') {
        if (!metadata) return false
        media = true
      }
      offset += length
    }
    return metadata && media
  } finally {
    await source.close()
  }
}

type Interval = [start: number, end: number]
type Timing = {
  video: { tick: number; times: number[]; end: number }
  audio?: { tick: number; sampleRate: number; segments: Interval[] }
  duration: number
}

const muxTick = 1 / 1000
const invalidTiming = () => new Error('A saída não conserva a linha do tempo de vídeo e áudio.')

function timeBase(stream: Stream) {
  const [numerator, denominator] = (stream.time_base ?? '').split('/').map(Number)
  const tick = numerator / denominator
  if (!Number.isFinite(tick) || tick <= 0) throw invalidTiming()
  return tick
}

function audioTiming(stream: Stream, packets: Interval[]) {
  const { start_pts: start, duration_ts: duration } = stream
  const sampleRate = Number(stream.sample_rate)
  if (start == null || duration == null || !Number.isSafeInteger(start) || !Number.isSafeInteger(duration) ||
      duration <= 0 || !Number.isSafeInteger(sampleRate) || sampleRate <= 0) throw invalidTiming()
  const tick = timeBase(stream)
  const end = start + duration
  const segments: Interval[] = []
  // Os limites da faixa excluem o atraso e o preenchimento sinalizados pelo contêiner.
  for (const [pts, stop] of packets.sort((a, b) => a[0] - b[0])) {
    const first = Math.max(pts, start)
    const last = Math.min(stop, end)
    if (last <= first) continue
    const previous = segments.at(-1)
    if (previous && first <= previous[1] + 1) previous[1] = Math.max(previous[1], last)
    else segments.push([first, last])
  }
  if (!segments.length || segments[0][0] !== start || segments.at(-1)![1] !== end) throw invalidTiming()
  return { tick, sampleRate, segments: segments.map(([first, last]): Interval => [first * tick, last * tick]) }
}

async function verifyRates(file: string, metadata: Awaited<ReturnType<typeof probe>>, metrics: Metrics): Promise<Timing> {
  const packets = await tool(process.env.POC_FFPROBE ?? 'ffprobe', [
    '-show_packets', '-show_entries', 'packet=stream_index,pts,duration:packet_side_data=', '-of', 'csv=p=0',
    ...probeArgs(file),
  ], metrics)
  const videoPTS: number[] = []
  const audioPackets: Interval[] = []
  for (const line of packets.trim().split(/\r?\n/)) {
    if (!line) continue
    const [index, pts, duration] = line.split(',').map(Number)
    if (index === metadata.video.index) {
      if (!Number.isSafeInteger(pts)) throw invalidTiming()
      videoPTS.push(pts)
    } else if (index === metadata.audio?.index) {
      if (!Number.isSafeInteger(pts) || !Number.isSafeInteger(duration) || duration <= 0) throw invalidTiming()
      audioPackets.push([pts, pts + duration])
    }
  }
  const tick = timeBase(metadata.video)
  const times = videoPTS.sort((a, b) => a - b).map(pts => pts * tick)
  if (!times.length || !times.every((time, i) => i === 0 || time - times[i - 1] >= 1 / limitsVideo.fps - 0.00005)) {
    throw new Error('Taxa de quadros fora dos limites experimentais.')
  }
  const { start_pts: start, duration_ts: duration } = metadata.video
  if (start == null || duration == null || !Number.isSafeInteger(start) || !Number.isSafeInteger(duration) ||
      start > videoPTS[0] || start + duration <= videoPTS.at(-1)!) throw invalidTiming()
  return {
    video: { tick, times, end: (start + duration) * tick },
    audio: metadata.audio && audioTiming(metadata.audio, audioPackets), duration: metadata.duration,
  }
}

function assertPreservedTiming(input: Timing, output: Timing, audioReencoded: boolean) {
  const before = input.video.times[0]
  const after = output.video.times[0]
  const videoTolerance = Math.min(input.video.tick + output.video.tick, muxTick)
  const offset = (original: number, result: number) => Math.abs((original - before) - (result - after))
  if (input.video.times.length !== output.video.times.length || offset(input.video.end, output.video.end) > videoTolerance ||
      input.video.times.some((pts, index) => offset(pts, output.video.times[index]) > videoTolerance)) throw invalidTiming()

  let durationTolerance = videoTolerance + muxTick
  if (input.audio && output.audio) {
    const original = input.audio.segments
    const result = output.audio.segments
    const audioPrecision = videoTolerance + Math.min(input.audio.tick + output.audio.tick, muxTick) + muxTick
    // A recodificação AAC pode arredondar uma borda à unidade de 1024 amostras.
    const aacFrame = audioReencoded ? 1024 / output.audio.sampleRate : 0
    if (original.length !== result.length || original.some(([start, end], i) =>
      offset(start, result[i][0]) > audioPrecision + (i === 0 ? aacFrame : 0) ||
      offset(end, result[i][1]) > audioPrecision + (i === original.length - 1 ? aacFrame : 0)) ||
      Math.abs((original.at(-1)![1] - original[0][0]) - (result.at(-1)![1] - result[0][0])) > audioPrecision + aacFrame) {
      throw invalidTiming()
    }
    durationTolerance = audioPrecision + aacFrame
  } else if (input.audio || output.audio) throw invalidTiming()
  if (Math.abs(input.duration - output.duration) > durationTolerance) throw invalidTiming()
}

export async function validateVideoDerivative(file: string, metrics: Metrics = { ffmpegRssKiB: 0 },
  reference?: { timing: Timing; audioReencoded: boolean }) {
  const result = await probe(file, metrics)
  const { video, audio, width, height, sar, angle, streams } = result
  const size = (await stat(file)).size
  if (size > limits.video || !within1080(width, height) || sar !== 1 || angle !== 0 ||
      video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p' || (audio && audio.codec_name !== 'aac') ||
      streams.length !== (audio ? 2 : 1) || result.sensitive || !await faststart(file, size)) {
    throw new Error('Derivado de vídeo incompatível.')
  }
  const timing = await verifyRates(file, result, metrics)
  if (reference) assertPreservedTiming(reference.timing, timing, reference.audioReencoded)
  await ffmpeg([...input(file), '-map', '0:v:0', '-map', '0:a:0?', '-f', 'null', '-'], metrics)
  return { ...result, frames: timing.video.times.length, timing }
}

export async function optimizeVideo(file: string, dir: string, metrics: Metrics) {
  if ((await stat(file)).size > limits.video) throw new Error('Vídeo fora dos limites experimentais.')
  const original = await probe(file, metrics)
  const { video, audio, width, height, sar, angle } = original
  if (video.codec_name === 'hevc' && !experimentalHEVC()) {
    throw new HEVCUnavailable()
  }
  const timing = await verifyRates(file, original, metrics)
  const canCopy = video.codec_name === 'h264' && video.pix_fmt === 'yuv420p' &&
    (!audio || audio.codec_name === 'aac') && within1080(width, height) && angle === 0 && sar === 1
  const optimized = join(dir, 'otimizado.mp4')
  const [outWidth, outHeight] = canCopy ? [width,height] : displaySize(original.displayWidth, original.displayHeight)
  const codecs = canCopy ? ['-c', 'copy'] : [
    '-vf', `scale=${outWidth}:${outHeight},setsar=1`, '-fps_mode', 'passthrough', '-enc_time_base:v', 'demux',
    '-c:v', 'libx264', '-threads', '2', '-preset', preset, '-crf', String(crf),
    '-pix_fmt', 'yuv420p', '-maxrate', maxrate, '-bufsize', buffer,
    ...(audio?.codec_name === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', bitrate]),
  ]
  await ffmpeg([
    ...input(file), '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1',
    '-map_metadata:s:v', '-1', '-map_metadata:s:a', '-1',
    '-map_chapters', '-1', ...codecs, '-movflags', '+faststart', '-fs', String(limits.video), optimized,
  ], metrics)
  const output = await validateVideoDerivative(optimized, metrics, { timing, audioReencoded: Boolean(audio && audio.codec_name !== 'aac') })
  if (output.width !== outWidth || output.height !== outHeight) throw new Error('A saída de vídeo não passou pela validação.')
  return { optimized, width: output.width, height: output.height, duration: output.duration, canCopy }
}

export async function extractPoster(file: string, dir: string, second: number, metrics: Metrics, duration?: number) {
  const previous = duration == null ? await probe(file, metrics) : undefined
  if (previous && (previous.sar !== 1 || previous.angle !== 0)) {
    throw new Error('O derivado anterior exige novo processamento antes da seleção de quadro.')
  }
  const bound = duration ?? previous!.duration
  if (!Number.isFinite(second) || second < 0 || second >= bound) throw new Error('Instante fora da duração do vídeo.')
  const frame = join(dir, 'quadro.png')
  const poster = join(dir, 'poster.webp')
  const { axis, quality, effort } = recipes.poster
  await ffmpeg([
    '-ss', String(second), ...input(file), '-map', '0:v:0', '-frames:v', '1',
    '-vf', `scale=w='min(iw,${axis})':h='min(ih,${axis})':force_original_aspect_ratio=decrease`,
    '-threads', '1', frame,
  ], metrics)
  await sharpInput(frame).toColourspace('srgb').webp({ quality, effort }).toFile(poster)
  await validateImage(poster, axis)
  return poster
}
