import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import sharp from 'sharp'
import { detectMedia } from '../src/media/ingest.ts'
import { derivativeRecipe, experimentalHEVC, extractPoster, HEVCUnavailable, optimizeImage, optimizeVideo, validateVideoDerivative } from '../src/media/processing.ts'

function ffmpeg(args: string[]) {
  execFileSync(process.env.POC_FFMPEG ?? 'ffmpeg', ['-nostdin', '-v', 'error', ...args], { timeout: 30_000, stdio: 'pipe' })
}

test('fotografias preservam geometria e alfa, removem EXIF e recusam arquivos incompletos', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-imagens-'))
  try {
    const fixtures = [
      { format: 'jpeg', size: [2000, 1000], expected: [960, 1920], alpha: false },
      { format: 'png', size: [640, 420], expected: [640, 420], alpha: true },
      { format: 'webp', size: [101, 101], expected: [101, 101], alpha: true },
    ] as const
    for (const [i, item] of fixtures.entries()) {
      const path = join(dir, 'entrada-' + i)
      const work = await mkdtemp(join(dir, 'saida-'))
      let input = sharp({ create: { width: item.size[0], height: item.size[1], channels: item.alpha ? 4 : 3,
        background: { r: 41, g: 61, b: 111, alpha: item.alpha ? 0.5 : 1 } } })
      if (item.format === 'jpeg') input = input.withMetadata({ orientation: 6 }).withExifMerge({
        IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '15/1 0/1 0/1' },
      })
      const bytes = await input.toFormat(item.format).toBuffer()
      await writeFile(path, bytes)
      assert.equal(await detectMedia(path), 'image/' + item.format)
      const started = performance.now()
      const result = await optimizeImage(path, work)
      assert.deepEqual([result.width, result.height], item.expected)
      const output = await sharp(result.optimized).metadata()
      const thumb = await sharp(result.thumbnail).metadata()
      assert.equal(output.hasAlpha, item.alpha)
      assert.equal(thumb.hasAlpha, item.alpha)
      assert.equal(output.space, 'srgb')
      assert.ok(!output.exif && !output.xmp && !output.icc && !output.iptc)
      assert.equal(Math.max(thumb.width, thumb.height), Math.min(320, Math.max(...item.expected)))
      console.info('FOTO_LOCAL', item.format, bytes.length, (await stat(result.optimized)).size,
        result.width, result.height, Math.round(performance.now() - started))
      await writeFile(path, bytes.subarray(0, Math.floor(bytes.length / 2)))
      await assert.rejects(optimizeImage(path, work))
    }
    assert.notEqual(derivativeRecipe('imagem'), derivativeRecipe('miniatura'))
    assert.notEqual(derivativeRecipe('poster', 0), derivativeRecipe('poster', 0.25))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('vídeo anamórfico e rotacionado mantém proporção, áudio e saída quadrada em pixels', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-videos-'))
  try {
    const source = join(dir, 'horizontal.mp4')
    const rotated = join(dir, 'vertical.mov')
    const work = await mkdtemp(join(dir, 'saida-'))
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=144x96:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440',
      '-t', '1', '-vf', 'setsar=4/3', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-metadata', 'location=+01.0000+002.0000/', source])
    ffmpeg(['-display_rotation', '90', '-i', source, '-c', 'copy', '-metadata', 'location=+01.0000+002.0000/', rotated])
    const metrics = { ffmpegRssKiB: 0 }
    const started = performance.now()
    const result = await optimizeVideo(rotated, work, metrics)
    assert.deepEqual([result.width, result.height], [96, 192])
    assert.equal(result.canCopy, false)
    const proof = await validateVideoDerivative(result.optimized)
    assert.equal(proof.sar, 1)
    assert.equal(proof.angle, 0)
    assert.equal(proof.sensitive, false)
    assert.equal(proof.audio?.codec_name, 'aac')
    const poster = await extractPoster(result.optimized, work, 0.5, metrics, result.duration)
    const frame = await sharp(poster).metadata()
    assert.deepEqual([frame.width, frame.height], [96, 192])
    await assert.rejects(extractPoster(result.optimized, work, Number.NaN, metrics, result.duration), /Instante/)
    await assert.rejects(extractPoster(result.optimized, work, result.duration, metrics, result.duration), /Instante/)
    const bytes = await readFile(result.optimized)
    const corrupt = join(dir, 'incompleto.mp4')
    await writeFile(corrupt, bytes.subarray(0, -301))
    await assert.rejects(validateVideoDerivative(corrupt))
    console.info('VIDEO_LOCAL', (await stat(rotated)).size, bytes.length, result.width, result.height, result.duration,
      Math.round(performance.now() - started), metrics.ffmpegRssKiB)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('HEIC sintético tem marca e metadados reais e permanece indisponível no processamento', async () => {
  const fixture = new URL('fixtures/sintetico-hevc.heic', import.meta.url)
  const bytes = await readFile(fixture)
  const { fileURLToPath } = await import('node:url')
  assert.equal(await detectMedia(fileURLToPath(fixture)), 'image/heic')
  const info = await sharp(bytes).metadata()
  assert.deepEqual([info.compression, info.width, info.height], ['hevc', 96, 64])
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-heic-'))
  try {
    await assert.rejects(optimizeImage(fileURLToPath(fixture), dir), /Formato de imagem indisponível/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('HEVC SDR passa pelo FFmpeg apenas com autorização experimental DEV', async () => {
  const previous = [process.env.ADMIN_ENV, process.env.POC_PUBLIC_ENV, process.env.POC_MEDIA_HEVC]
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-hevc-'))
  try {
    const source = join(dir, 'entrada.mp4')
    ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=96x96:rate=24', '-t', '1', '-c:v', 'libx265',
      '-x265-params', 'pools=none:frame-threads=1:log-level=error', '-tag:v', 'hvc1', source])
    assert.equal(await detectMedia(source), 'video/mp4')
    process.env.ADMIN_ENV = 'dev'
    process.env.POC_PUBLIC_ENV = 'dev'
    delete process.env.POC_MEDIA_HEVC
    const metrics = { ffmpegRssKiB: 0 }
    await assert.rejects(optimizeVideo(source, dir, metrics), HEVCUnavailable)
    process.env.POC_MEDIA_HEVC = '1'
    for (const env of ['hml','prd']) {
      process.env.POC_PUBLIC_ENV = env
      assert.equal(experimentalHEVC(), false)
    }
    process.env.POC_PUBLIC_ENV = 'dev'
    const started = performance.now()
    const cpu = process.cpuUsage()
    const result = await optimizeVideo(source, dir, metrics)
    assert.equal(result.canCopy, false)
    const proof = await validateVideoDerivative(result.optimized)
    assert.equal(proof.video.codec_name, 'h264')
    assert.equal(proof.audio, undefined)
    assert.deepEqual([proof.width, proof.height], [96, 96])
    const poster = await extractPoster(result.optimized, dir, 0, metrics, proof.duration)
    const frame = await sharp(poster).metadata()
    assert.deepEqual([frame.format, frame.space, frame.width, frame.height], ['webp', 'srgb', 96, 96])
    const [input, output, preview] = await Promise.all([stat(source), stat(result.optimized), stat(poster)])
    const nodeCPU = process.cpuUsage(cpu)
    console.info('HEVC_LOCAL', input.size, output.size, proof.width, proof.height, proof.duration,
      Math.round(performance.now() - started), metrics.ffmpegRssKiB, input.size + output.size + preview.size,
      Math.round((nodeCPU.user + nodeCPU.system) / 1000))
  } finally {
    for (const [i, key] of ['ADMIN_ENV','POC_PUBLIC_ENV','POC_MEDIA_HEVC'].entries()) {
      if (previous[i] === undefined) delete process.env[key]
      else process.env[key] = previous[i]
    }
    await rm(dir, { recursive: true, force: true })
  }
})

test('VFR conserva a variação temporal e rejeita 61 fps e HDR fora do recorte', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-vfr-'))
  try {
    const work = await mkdtemp(join(dir, 'saida-'))
    const input = (name: string, rate: number, options: string[]) => {
      const path = join(dir, name + '.mp4')
      ffmpeg(['-f', 'lavfi', '-i', `testsrc2=size=96x64:rate=${rate}`, '-t', '1',
        ...options, '-c:v', 'libx264', '-threads', '2', path])
      return path
    }
    const vfr = input('vfr', 30, ['-vf', "select='not(eq(mod(n,5),1))'", '-fps_mode', 'passthrough'])
    const packets = (file: string) => execFileSync(process.env.POC_FFPROBE ?? 'ffprobe', ['-v', 'error', '-select_streams', 'v:0',
      '-show_packets', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file], { encoding: 'utf8' })
      .trim().split('\n').map(line => Number(line.split(',')[0])).sort((a, b) => a - b)
    const metrics = { ffmpegRssKiB: 0 }
    const result = await optimizeVideo(vfr, work, metrics)
    assert.equal(result.canCopy, true)
    const times = packets(vfr)
    assert.deepEqual(packets(result.optimized), times)
    assert.ok(times.some((time, i) => i > 0 && time - times[i - 1] > 0.04))
    await assert.rejects(optimizeVideo(input('61fps', 61, []), dir, metrics), /limites/)
    await assert.rejects(optimizeVideo(input('hdr', 24, [
      '-colorspace', 'bt2020nc', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084',
    ]), dir, metrics), /HDR/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('transcodificação VFR conserva os PTS e a sincronização do áudio e rejeita perdas relevantes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-transcodificar-vfr-'))
  try {
    const source = join(dir, 'vfr-pcm.mov')
    const fixture = (file: string, excluded: number) => ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=size=144x96:rate=30:duration=2',
      '-itsoffset', '0.125', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1.60',
      '-vf', `select='not(eq(mod(n,5),${excluded}))',setsar=4/3`, '-fps_mode', 'passthrough',
      '-c:v', 'libx264', '-threads', '2', '-c:a', 'pcm_s16le', '-output_ts_offset', '0.5', file])
    fixture(source, 1)

    const inspect = (file: string) => JSON.parse(execFileSync(process.env.POC_FFPROBE ?? 'ffprobe', [
      '-v', 'error', '-show_streams', '-show_packets',
      '-show_entries', 'stream=codec_name,index,time_base,start_time,duration,has_b_frames:packet=stream_index,pts_time',
      '-of', 'json', file,
    ], { encoding: 'utf8' })) as {
      streams: { codec_name: string; index: number; time_base: string; start_time: string; duration: string; has_b_frames: number }[]
      packets: { stream_index: number; pts_time: string }[]
    }
    const original = inspect(source)
    const metrics = { ffmpegRssKiB: 0 }
    const converted = await optimizeVideo(source, dir, metrics)
    assert.equal(converted.canCopy, false)
    const proof = await validateVideoDerivative(converted.optimized)
    const output = inspect(converted.optimized)
    const timestamps = (file: ReturnType<typeof inspect>) => file.packets.filter(p => p.stream_index === file.streams[0].index)
      .map(p => Number(p.pts_time)).sort((a, b) => a - b)
    const before = timestamps(original)
    const after = timestamps(output)
    const tick = (value: string) => { const [a, b] = value.split('/').map(Number); return a / b }
    const videoTolerance = Math.min(tick(original.streams[0].time_base) + tick(output.streams[0].time_base), 0.001)
    assert.ok(original.streams[0].has_b_frames > 0)
    assert.equal(before[0], 0.5)
    assert.equal(after[0], 0)
    assert.equal(proof.frames, before.length)
    assert.equal(after.length, before.length)
    assert.ok(before.some((value, i) => i > 0 && value - before[i - 1] > 0.05))
    assert.ok(before.every((pts, i) => Math.abs(pts - before[0] - (after[i] - after[0])) <= videoTolerance))
    assert.ok(Math.abs(Number(original.streams[0].duration) - Number(output.streams[0].duration)) <= videoTolerance)
    assert.equal(original.streams[1].codec_name, 'pcm_s16le')
    assert.equal(proof.audio?.codec_name, 'aac')
    const audioTolerance = videoTolerance + 2 / 48000 + 1 / 1000 + 1024 / 48000
    const start = (file: ReturnType<typeof inspect>, times: number[]) => Number(file.streams[1].start_time) - times[0]
    assert.ok(start(original, before) >= 0.12)
    assert.ok(Math.abs(start(original, before) - start(output, after)) <= audioTolerance)
    assert.ok(Math.abs(Number(original.streams[1].duration) - Number(output.streams[1].duration)) <= audioTolerance)
    console.info('AV_LOCAL', before.length, converted.duration, start(original, before), start(output, after),
      original.streams[1].duration, output.streams[1].duration, videoTolerance, audioTolerance)

    const secondSource = join(dir, 'pts-alterados.mov')
    fixture(secondSource, 2)
    const altered = (await optimizeVideo(secondSource, await mkdtemp(join(dir, 'segunda-saida-')), metrics)).optimized
    const alteredProof = await validateVideoDerivative(altered)
    assert.equal(alteredProof.frames, proof.frames)
    assert.equal(alteredProof.duration, proof.duration)
    const reference = { timing: proof.timing, audioReencoded: false }
    await assert.rejects(validateVideoDerivative(altered, metrics, reference), /linha do tempo/)
    const noAudio = join(dir, 'sem-audio.mp4')
    ffmpeg(['-i', converted.optimized, '-an', '-c:v', 'copy', '-movflags', '+faststart', noAudio])
    await assert.rejects(validateVideoDerivative(noAudio, metrics, reference), /linha do tempo/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
