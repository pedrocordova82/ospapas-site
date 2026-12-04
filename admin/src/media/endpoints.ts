import { assertOperational, requireDirectConnection, session, type DatabaseClient } from '../security/database.ts'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { APIError, type Endpoint, type PayloadRequest } from 'payload'
import { actor, deny, relationID, rejectNested } from '../access/policies.ts'
import { sql } from '@payloadcms/db-postgres'
import { grantUse, useID } from './uses.ts'
import { eligiblePoster, validAlt } from './approval.ts'
import { detectMedia, receiveBody } from './ingest.ts'
import { limits, mediaPool, originalKey, reservation, temporaryRoot, type Media } from './model.ts'
import { confirmVersion, legacyFiles, verifyFile, type FileProof, type MediaFiles } from './versions.ts'
import { checkMediaObject, fetchMediaFile, fetchMediaObject, physicalProof, revalidateObjects, storeMediaFile, verifyMediaIdentity } from './objects.ts'
import { headObject, storage } from './storage.ts'
import { auditContext, checkUnit, lockOperator } from '../security/controls.ts'
import { publicationEnvironment } from '../publication/store.ts'
import { processingAuthority } from './authorization.ts'
import { coordinateSQL, reconcileSecurity, securitySuspended } from '../security/coordination.ts'

async function operator(req: PayloadRequest) {
  const user = actor(req)
  if (!user) deny()
  await checkUnit(req, user)
  return user
}

async function body(req: PayloadRequest, keys: string[]): Promise<Record<string, unknown>> {
  const reader = req.body?.getReader()
  if (!reader) return {}
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > 8192) {
        await reader.cancel()
        throw new APIError('Metadados grandes demais.', 413)
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  if (length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString())
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
    if (Object.keys(parsed).some(key => !keys.includes(key))) deny('Campo de mídia protegido ou desconhecido.')
    return parsed as Record<string, unknown>
  } catch (error) {
    if (error instanceof APIError) throw error
    throw new APIError('Metadados inválidos.', 400)
  }
}

async function scopedMedia(req: PayloadRequest, uuid = req.routeParams?.uuid) {
  await operator(req)
  if (typeof uuid !== 'string' || !/^[0-9a-f-]{36}$/.test(uuid)) throw new APIError('Mídia indisponível.', 404)
  const { docs: [doc] } = await req.payload.find({
    collection: 'midias', where: { uuid: { equals: uuid } }, limit: 1,
    depth: 0, overrideAccess: false, req,
  })
  if (!doc) throw new APIError('Mídia indisponível.', 404)
  return doc
}

const reserve: Endpoint['handler'] = async req => {
  const user = await operator(req)
  const data = await body(req, ['arquivo', 'tipo', 'tamanho', 'regional'])
  const { arquivo, tipo, tamanho } = data
  if (typeof arquivo !== 'string' || !arquivo.trim() || arquivo.length > 160 ||
      [...arquivo].some(char => char.charCodeAt(0) < 32 || char === '/' || char === String.fromCharCode(92)) ||
      (tipo !== 'imagem' && tipo !== 'video') || typeof tamanho !== 'number' ||
      !Number.isSafeInteger(tamanho) || tamanho <= 0) throw new APIError('Reserva inválida.', 400)
  if (tamanho > limits[tipo]) throw new APIError('Tamanho excede o limite desta mídia.', 413)
  rejectNested(data.regional)
  const assigned = relationID(user.regional)
  if (user.perfil === 'regional' && Object.hasOwn(data, 'regional') && relationID(data.regional) !== assigned) deny()
  const regional = user.perfil === 'regional' ? assigned : relationID(data.regional)
  if (regional && !await req.payload.findByID({
    collection: 'regionais', id: regional, depth: 0, req, overrideAccess: false, disableErrors: true,
  })) deny('Unidade indisponível.')

  requireDirectConnection()
  const client = await mediaPool(req.payload).connect()
  let locked = false
  try {
    const { rows: [lock] } = await client.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock(502011) AS acquired')
    locked = lock.acquired
    if (!locked) throw new APIError('Outra reserva em andamento. Tente novamente.', 429)
    const { rows: [usage] } = await client.query<{ global: string; regional: string; recente: string }>(`
      SELECT
        coalesce(sum(c.tamanho) FILTER (WHERE c.utilizada OR c.reservada), 0) AS global,
        coalesce(sum(c.tamanho) FILTER (WHERE c.regional_id IS NOT DISTINCT FROM $1::integer
          AND (c.utilizada OR c.reservada)), 0) AS regional,
        (SELECT count(*) FROM midias WHERE operador = $2 AND created_at > now() - interval '1 minute') AS recente
      FROM midias_cota_exp c
    `, [regional ?? null, user.id])
    if (Number(usage.recente) >= limits.requestsPerMinute) throw new APIError('Limite de reservas por minuto.', 429)
    if (Number(usage.global) + tamanho > limits.global || Number(usage.regional) + tamanho > limits.regional) {
      throw new APIError('Cota de originais e reservas excedida.', 409)
    }
    const uuid = randomUUID()
    const expira = new Date(Date.now() + limits.uploadMinutes * 60_000).toISOString()
    const doc = await req.payload.create({
      collection: 'midias', overrideAccess: false, req, context: { mediaReservation: reservation },
      data: { arquivo, tipo, tamanho, regional, uuid, operador: Number(user.id), fase: 'reservada', expira },
    })
    return Response.json({ id: doc.id, uuid, expira }, { status: 201 })
  } finally {
    try {
      if (locked) await client.query('SELECT pg_advisory_unlock(502011)')
    } finally {
      client.release()
    }
  }
}

async function processingChange(
  req: PayloadRequest,
  change: (client: DatabaseClient) => Promise<void>,
) {
  const client = await mediaPool(req.payload).connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    await assertOperational(client)
    await lockOperator(client, req)
    if (await securitySuspended(client, publicationEnvironment())) {
      throw new APIError('Mudança de segurança pendente de reconciliação.', 503)
    }
    await change(client)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

const upload: Endpoint['handler'] = async req => {
  const user = await operator(req)
  const doc = await scopedMedia(req)
  if (doc.operador !== Number(user.id)) deny('Esta reserva pertence a outra conta.')
  const stream = req.body
  if (!stream) throw new APIError('Envie o conteúdo do arquivo.', 400)
  const declared = req.headers.get('content-length')
  if (declared !== null && Number(declared) !== doc.tamanho) throw new APIError('Tamanho diferente da reserva.', 413)
  const pool = mediaPool(req.payload)
  const scope = relationID(doc.regional) ?? null
  await processingChange(req, async client => {
    const taken = await client.query(`
      UPDATE midias SET fase = 'recebendo'
      WHERE id = $1 AND fase = 'reservada' AND expira > now()
        AND operador = $2 AND regional_id IS NOT DISTINCT FROM $3::integer
    `, [doc.id, user.id, scope])
    if (!taken.rowCount) throw new APIError('Reserva expirada ou já utilizada.', 409)
  })
  const root = temporaryRoot('envios')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(root, 'envio-'))
  const key = originalKey(doc.uuid)
  try {
    const file = join(dir, 'entrada')
    const digest = await receiveBody(stream, file, doc.tamanho, req.signal)
    const mime = await detectMedia(file)
    if (mime === 'image/heic') throw new APIError('HEIC/HEIF indisponível. Envie JPEG, PNG ou WebP estático.', 415)
    if (!mime?.startsWith(doc.tipo === 'imagem' ? 'image/' : 'video/')) {
      throw new APIError('Conteúdo incompatível com os formatos autorizados.', 415)
    }
    const destination = await pool.connect()
    try {
      await storeMediaFile(destination, { id: Number(doc.id), scope, actor: Number(user.id),
        proof: { chave: key, sha256: digest, tamanho: doc.tamanho }, file, mime, recipe: 'origem', operation: 'envio' })
    } finally {
      destination.release()
    }
    await processingChange(req, async client => {
      const queued = await client.query(`
        UPDATE midias SET fase = 'pendente', digest = $2, mime = $3, origem = $4,
          operador_processamento = $5, updated_at = now()
        WHERE id = $1 AND fase = 'recebendo' AND expira > now()
          AND operador = $5 AND regional_id IS NOT DISTINCT FROM $6::integer
      `, [doc.id, digest, mime, key, user.id, scope])
      if (!queued.rowCount) throw new APIError('A reserva expirou durante o envio.', 409)
    })
    return Response.json({ fase: 'pendente' }, { status: 202 })
  } catch (error) {
    await pool.query("UPDATE midias SET fase = 'falhou', erro = 'envio' WHERE id = $1 AND fase = 'recebendo'", [doc.id])
    if (error instanceof APIError) throw error
    throw new APIError('Falha ao receber o arquivo.', 422)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const processingStatus: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  return Response.json({
    fase: doc.fase,
    bytesReservados: doc.tamanho,
    bytesConfirmados: doc.digest ? doc.tamanho : doc.fase === 'recebendo' ? null : 0,
    aprovadoEditorialmente: doc.publicado,
    ...(doc.erro ? { erro: doc.erro,
      ...(doc.erro === 'formato_hevc' ? { mensagem: 'HEVC indisponível. Envie um vídeo H.264.' } : {}) } : {}),
  }, { headers: { 'Cache-Control': 'private, no-store' } })
}

const retry: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  await processingChange(req, async client => {
    const changed = await client.query(`
      UPDATE midias SET fase = 'pendente', erro = null, operador_processamento = $2, updated_at = now()
      WHERE id = $1 AND digest IS NOT NULL AND tentativa < $3 AND NOT publicado
        AND regional_id IS NOT DISTINCT FROM $4::integer
        AND (fase = 'falhou' OR (fase = 'pendente' AND NOT ${processingAuthority}))
    `, [doc.id, actor(req)!.id, limits.attempts, relationID(doc.regional) ?? null])
    if (!changed.rowCount) throw new APIError('Mídia sem tentativa disponível.', 409)
  })
  return Response.json({ fase: 'pendente' }, { status: 202 })
}

const publish: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  const { alt: value } = await body(req, ['alt'])
  if (value !== undefined && (typeof value !== 'string' || value.length > 250)) {
    throw new APIError('Texto alternativo inválido.', 400)
  }
  const regional = relationID(doc.regional)
  const client = await mediaPool(req.payload).connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    await lockOperator(client, req)
    await auditContext(client, req)
    await client.query('SELECT pg_advisory_xact_lock_shared(502052)')
    const { rows: [current] } = await client.query<{
      tipo: string; posterior: string | null; alt: string | null;
    }>(`
      SELECT tipo, posterior, alt FROM midias
      WHERE id = $1 AND regional_id IS NOT DISTINCT FROM $2::integer
        AND fase = 'pronta' AND NOT publicado
      FOR UPDATE
    `, [doc.id, regional ?? null])
    const version = current && await confirmedAsset(client, Number(doc.id))
    if (!current || !version) throw new APIError('A aprovação exige mídia pronta com versão confirmada.', 409)

    const { rows: [{ impedida, incidente }] } = await client.query(`
      SELECT public.poc_uso_midia_impedido(NULL,m.uuid::uuid,v.id,p.uuid::uuid,v.poster_versao_id,NULL,NULL,NULL,NULL) AS impedida,
        public.poc_versao_midia_em_incidente(v.id) OR public.poc_versao_midia_em_incidente(v.poster_versao_id) AS incidente
      FROM midias m JOIN midias_vigentes v ON v.midia_id=m.id LEFT JOIN midias p ON p.id=v.poster_midia_id
      WHERE m.id=$1
    `, [doc.id])
    if (incidente) throw new APIError('Objetos da versão indisponíveis ou incompatíveis.', 409)
    if (impedida) throw new APIError('A mídia está sob revogação de segurança.', 409)

    const alt = typeof value === 'string' ? value.trim() : current.alt ?? ''
    if (current.tipo === 'imagem' && !validAlt(alt)) {
      throw new APIError('Informe um texto alternativo descritivo.', 400)
    }
    let posterFiles: MediaFiles | undefined
    if (current.tipo === 'video' && current.posterior !== null) {
      const { rows: [image] } = await client.query<Record<string, unknown>>(`
        SELECT tipo,fase,regional_id AS regional,digest,otimizado,publicado,alt FROM midias
        WHERE id = $1 AND tipo = 'imagem' AND regional_id IS NOT DISTINCT FROM $2::integer
        FOR SHARE
      `, [current.posterior, regional ?? null])
      const poster = image && await confirmedAsset(client, Number(current.posterior))
      if (!eligiblePoster(image, regional, true) || !poster || poster.id !== version.poster_versao_id) {
        throw new APIError('O pôster personalizado deve ser uma imagem validada e publicada do mesmo âmbito, com texto alternativo.', 409)
      }
      posterFiles = poster.arquivos
    }
    await verifyVersionObjects(client, [version.arquivos, posterFiles], { legacy: true, lock: true })
    await client.query(`
      UPDATE midias SET publicado = true, alt = $2, updated_at = now() WHERE id = $1
    `, [doc.id, alt])
    await client.query('COMMIT')
    return Response.json({ publicado: true })
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

async function confirmedAsset(client: DatabaseClient, id: number) {
  const { rows: [version] } = await client.query<{ id: string; arquivos: MediaFiles; poster_versao_id: string | null }>(
    'SELECT id, arquivos, poster_versao_id FROM midias_vigentes WHERE midia_id=$1', [id],
  )
  return version
}

async function verifyVersionObjects(client: DatabaseClient, files: (MediaFiles | undefined)[],
  options?: { legacy?: boolean; lock?: boolean }) {
  try {
    await revalidateObjects(client, files.flatMap(file => file ? Object.values(file) : []), options)
  } catch {
    throw new APIError('Objetos da versão indisponíveis ou incompatíveis.', 409)
  }
}

const readVersion: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  const version = await confirmedAsset(mediaPool(req.payload), Number(doc.id))
  if (!version || doc.fase !== 'pronta') throw new APIError('Versão de mídia indisponível.', 404)
  return Response.json({ versaoAtual: version.id }, { headers: { 'Cache-Control': 'private, no-store' } })
}

const reconcileVersion: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  if (actor(req)?.perfil !== 'geral') deny()
  await body(req, [])
  const pool = mediaPool(req.payload)
  const { rows: [row] } = await pool.query<Media>('SELECT * FROM midias WHERE id=$1', [doc.id])
  if (row.fase !== 'pronta' || row.versao_atual) throw new APIError('A conciliação exige mídia legada pronta e sem versão.', 409)
  const custom = relationID(row.posterior)
  const image = custom ? await confirmedAsset(pool, custom) : undefined
  if (row.posterior != null && !image) throw new APIError('Reconcilie primeiro a imagem do pôster.', 409)
  let files: MediaFiles
  try {
    files = await legacyFiles(pool, row)
  } catch {
    throw new APIError('Integridade dos objetos legados não confirmada.', 409)
  }
  let version: string | null = null
  await processingChange(req, async client => {
    await auditContext(client, req)
    await verifyVersionObjects(client, [files, image?.arquivos], { legacy: true })
    version = await confirmVersion(client, row, 'reconciliar', {
      arquivos: files, largura: row.largura, altura: row.altura, duracao: row.duracao,
      posterior: custom, posterVersao: image?.id,
    })
    if (!version) throw new APIError('O estado da mídia legada mudou ou é incompatível.', 409)
  })
  return Response.json({ versaoAtual: version })
}

const reconcileObjects: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  const user = actor(req)!
  if (user.perfil !== 'geral') deny()
  const { versao } = await body(req, ['versao'])
  if (versao != null && (typeof versao !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(versao))) {
    throw new APIError('Versão administrativa inválida.', 400)
  }
  const client = await mediaPool(req.payload).connect()
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-reconciliar-'))
  try {
    const { rows } = await client.query<{ arquivos: MediaFiles; mime: string }>(`
      SELECT arquivos,mime FROM midias_versoes WHERE midia_id=$1 AND ($2::uuid IS NULL OR id=$2) ORDER BY sequencia
    `, [doc.id, versao ?? null])
    if (!rows.length) throw new APIError('Confirme primeiro a versão administrativa.', 409)
    const proofs = new Map<string, { role: string; proof: FileProof; mime: string }>()
    for (const row of rows) {
      for (const [role, proof] of Object.entries(row.arquivos)) {
        const mime = role === 'origem' ? row.mime : role === 'otimizado' && doc.tipo === 'video' ? 'video/mp4' : 'image/webp'
        const prior = proofs.get(proof.chave)
        if (prior && (prior.proof.sha256 !== proof.sha256 || prior.proof.tamanho !== proof.tamanho || prior.mime !== mime)) {
          throw new APIError('Provas históricas incompatíveis.', 409)
        }
        proofs.set(proof.chave, { role, proof, mime })
      }
    }
    let index = 0
    for (const { role, proof, mime } of proofs.values()) {
      if (await checkMediaObject(client, proof)) continue
      const head = await headObject(proof.chave)
      if (head.ContentType !== mime || head.ContentLength !== proof.tamanho) {
        throw new APIError('Metadados incompatíveis com a prova histórica.', 409)
      }
      const observedVersion = head.VersionId === 'null' ? undefined : head.VersionId
      const file = observedVersion ? undefined : join(dir, String(index++))
      if (file) {
        await fetchMediaFile(client, proof.chave, file, proof.tamanho, proof)
        await verifyFile(file, proof)
      }
      await storeMediaFile(client, { id: Number(doc.id), scope: relationID(doc.regional) ?? null, actor: Number(user.id),
        proof, mime, recipe: 'legado:' + role, operation: 'reconciliar', observedVersion, file })
    }
    return Response.json({ objetosConfirmados: proofs.size })
  } catch (error) {
    if (error instanceof APIError) throw error
    throw new APIError('A identidade física não pôde ser conciliada.', 409)
  } finally {
    client.release()
    await rm(dir, { recursive: true, force: true })
  }
}

const reusePhoto: Endpoint['handler'] = async req => {
  const user = await operator(req)
  if (user.perfil !== 'geral') deny()
  const doc = await scopedMedia(req)
  const { alt, membro } = await body(req, ['alt', 'membro'])
  const member = relationID(membro)
  if (!member || typeof membro !== 'number') throw new APIError('Selecione o membro de origem.', 400)
  if (alt != null && !validAlt(alt)) throw new APIError('Informe um texto alternativo descritivo.', 400)
  if (doc.tipo !== 'imagem' || doc.fase !== 'pronta' || !relationID(doc.regional)) {
    throw new APIError('Selecione uma fotografia regional pronta.', 409)
  }
  const pool = mediaPool(req.payload)
  const version = await confirmedAsset(pool, Number(doc.id))
  if (!version) throw new APIError('A fotografia exige versão confirmada.', 409)
  let result: number | null = null
  await processingChange(req, async client => {
    await client.query('SELECT pg_advisory_xact_lock(502011), pg_advisory_xact_lock_shared(502052)')
    let objects: string[]
    try {
      objects = await Promise.all(Object.values(version.arquivos).map(proof => verifyMediaIdentity(client, proof)))
      await revalidateObjects(client, Object.values(version.arquivos))
    } catch {
      throw new APIError('A fotografia exige objetos físicos verificados.', 409)
    }
    const correlation = randomUUID()
    const { destination, bucket } = storage()
    await auditContext(client, req)
    const { rows: [row] } = await client.query<{ id: number | null }>('SELECT public.poc_reaproveitar_midia($1,$2) AS id',
      await physicalProof(client, 'reaproveitar_midia', Number(user.id), doc.id, version.id,
        typeof alt === 'string' ? alt.trim() : null, correlation, publicationEnvironment(), objects, member, destination, bucket))
    if (!row.id) throw new APIError('Fotografia indisponível para reaproveitamento.', 409)
    result = row.id
  })
  return Response.json({ id: result }, { status: 201 })
}

function archiveMedia(archived: boolean): Endpoint['handler'] {
  return async req => {
    const doc = await scopedMedia(req)
    await body(req, [])
    await processingChange(req, async client => {
      const { rows: [row] } = await client.query<{ ok: boolean }>('SELECT public.poc_arquivar_midia($1,$2) AS ok',
        await physicalProof(client, 'arquivo_midia', Number(actor(req)!.id), doc.id, archived, publicationEnvironment()))
      if (!row.ok) throw new APIError('Mídia indisponível para alteração de arquivamento.', 409)
    })
    return Response.json({ arquivada: archived })
  }
}

const archiveStatus: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  const { rows: [row] } = await mediaPool(req.payload).query<{ arquivada: boolean }>(
    'SELECT arquivada FROM midias_arquivamentos WHERE midia_id=$1', [doc.id])
  return Response.json({ arquivada: row?.arquivada === true }, { headers: { 'Cache-Control': 'private, no-store' } })
}

const mediaConsumption: Endpoint['handler'] = async req => {
  if ((await operator(req)).perfil !== 'geral') deny()
  const { rows: [consumption] } = await mediaPool(req.payload).query(`
    WITH logical AS (
      SELECT regional_id AS regional,
        coalesce(sum(tamanho) FILTER (WHERE utilizada AND NOT reservada),0) AS utilizados,
        coalesce(sum(tamanho) FILTER (WHERE reservada),0) AS reservados
      FROM midias_cota_exp GROUP BY regional_id
    ), versions AS (
      SELECT v.id,v.regional_id,f.key AS papel,(f.value->>'tamanho')::bigint AS bytes,
        f.value->>'chave' AS chave FROM midias_versoes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f
      WHERE NOT (f.key='miniatura' AND f.value=v.arquivos->'poster')
    ), physical AS (
      SELECT o.id,o.receita,o.tamanho,count(DISTINCT b.midia_id) AS ativos,
        bool_or(v.id IS NOT NULL) AS retida FROM midias_objetos o
      JOIN midias_objetos_vinculos b ON b.objeto_id=o.id LEFT JOIN versions v ON v.chave=b.chave_logica
      GROUP BY o.id
    )
    SELECT coalesce((SELECT json_agg(logical ORDER BY regional NULLS FIRST) FROM logical),'[]') AS logico,
      (SELECT json_build_object('retidos',coalesce(sum(bytes),0),
        'derivados',coalesce(sum(bytes) FILTER (WHERE papel<>'origem'),0)) FROM versions) AS versoes,
      (SELECT json_build_object('objetos',count(*),'bytes',coalesce(sum(tamanho),0),
        'compartilhados',coalesce(sum(tamanho) FILTER (WHERE ativos>1),0),
        'foraDeVersoes',coalesce(sum(tamanho) FILTER (WHERE NOT retida),0)) FROM physical) AS fisico
  `)
  return Response.json(consumption, { headers: { 'Cache-Control': 'private, no-store' } })
}

const poster: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  const data = await body(req, ['imagem', 'segundo'])
  if (doc.tipo !== 'video' || doc.fase !== 'pronta' || doc.publicado) throw new APIError('Pôster exige vídeo pronto em rascunho.', 409)
  const pool = mediaPool(req.payload)
  if (Object.hasOwn(data, 'imagem')) {
    rejectNested(data.imagem)
    const id = relationID(data.imagem)
    if (!id || Object.hasOwn(data, 'segundo')) throw new APIError('Informe apenas uma seleção de pôster.', 400)
    const image = await req.payload.findByID({
      collection: 'midias', id, depth: 0, overrideAccess: false, req, disableErrors: true,
    })
    if (!eligiblePoster(image, relationID(doc.regional), false)) {
      deny('Imagem de pôster indisponível neste âmbito.')
    }
    const { rows: [row] } = await pool.query<Media>('SELECT * FROM midias WHERE id=$1', [doc.id])
    const [videoVersion, imageVersion] = await Promise.all([confirmedAsset(pool, row.id), confirmedAsset(pool, id)])
    if (!videoVersion || !imageVersion) throw new APIError('Confirme as versões do vídeo e do pôster.', 409)
    await processingChange(req, async client => {
      await auditContext(client, req)
      await verifyVersionObjects(client, [videoVersion.arquivos, imageVersion.arquivos])
      if (!await confirmVersion(client, row, 'poster', { posterior: id, posterVersao: imageVersion.id })) {
        throw new APIError('O estado da mídia mudou.', 409)
      }
    })
    return Response.json({ fase: 'pronta' })
  }
  if (typeof data.segundo !== 'number' || !Number.isFinite(data.segundo) || data.segundo < 0 ||
      data.segundo >= doc.duracao) throw new APIError('Instante fora do vídeo.', 400)
  await processingChange(req, async client => {
    const updated = await client.query(`
      UPDATE midias SET fase = 'pendente', segundo = $2, posterior = null,
        operador_processamento = $3, updated_at = now()
      WHERE id = $1 AND fase = 'pronta' AND NOT publicado AND tentativa < $4
        AND regional_id IS NOT DISTINCT FROM $5::integer
    `, [doc.id, data.segundo, actor(req)!.id, limits.attempts, relationID(doc.regional) ?? null])
    if (!updated.rowCount) throw new APIError('O estado da mídia mudou ou as tentativas terminaram.', 409)
  })
  return Response.json({ fase: 'pendente' }, { status: 202 })
}

const withdrawApproval: Endpoint['handler'] = async req => {
  if (actor(req)?.perfil !== 'geral') deny()
  const doc = await scopedMedia(req)
  const client = await mediaPool(req.payload).connect()
  let securityID: string | undefined
  let committing = false
  try {
    await client.query('BEGIN')
    await lockOperator(client, req)
    await auditContext(client, req)
    securityID = await coordinateSQL(client, req.payload, { entidade: 'midias', registro: Number(doc.id) })
    const changed = await client.query(
      'UPDATE midias SET publicado = false, updated_at = now() WHERE id = $1 AND publicado', [doc.id],
    )
    if (!changed.rowCount) throw new APIError('A mídia já está sem aprovação.', 409)
    committing = true
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    if (committing) throw new APIError('Mudança de segurança pendente de reconciliação.', 503)
    if (securityID) await reconcileSecurity(req.payload, securityID, 'rollback')
    throw error
  } finally {
    client.release()
  }
  try {
    await reconcileSecurity(req.payload, securityID!, 'commit')
  } catch {
    throw new APIError('Mudança de segurança pendente de reconciliação.', 503)
  }
  return Response.json({ publicado: false })
}

const download: Endpoint['handler'] = async req => {
  const doc = await scopedMedia(req)
  const kind = req.routeParams?.arquivo
  if (kind !== 'otimizado' && kind !== 'miniatura' && kind !== 'poster') {
    throw new APIError('Arquivo indisponível.', 404)
  }
  const { rows: [media] } = await mediaPool(req.payload).query<Pick<Media,
    'tipo' | 'fase' | 'regional_id' | 'publicado' | 'posterior' | 'uuid' | 'versao_atual' | 'otimizado' | 'miniatura' | 'poster'
  > & { arquivos: MediaFiles | null; poster_versao_id: string | null;
    imagem: (Record<string, unknown> & { uuid: string; arquivos: MediaFiles | null; versao: string | null; versao_atual: string | null }) | null
  }>(`
    SELECT m.tipo, m.fase, m.regional_id, m.publicado, m.posterior, m.uuid, m.versao_atual,
      m.otimizado, m.miniatura, m.poster, v.arquivos, v.poster_versao_id,
      CASE WHEN i.id IS NOT NULL THEN jsonb_build_object(
        'tipo',i.tipo,'fase',i.fase,'regional',i.regional_id,'digest',i.digest,'otimizado',i.otimizado,
        'publicado',i.publicado,'alt',i.alt,'uuid',i.uuid,'versao_atual',i.versao_atual,'versao',iv.id,'arquivos',iv.arquivos)
      END AS imagem
    FROM midias m
    LEFT JOIN midias_vigentes v ON v.midia_id=m.id
    LEFT JOIN midias i ON $2='poster' AND i.id=m.posterior AND i.regional_id IS NOT DISTINCT FROM m.regional_id
    LEFT JOIN midias_vigentes iv ON iv.midia_id=i.id
    WHERE m.id=$1 AND m.regional_id IS NOT DISTINCT FROM $3::integer
  `, [doc.id, kind, relationID(doc.regional) ?? null])
  if (!media || media.fase !== 'pronta' || (media.versao_atual && !media.arquivos)) {
    throw new APIError('Arquivo indisponível.', 404)
  }
  let proof: FileProof | undefined = media.arquivos?.[kind]
  let legacyKey = media[kind]
  let ownerUUID = media.uuid
  if (kind === 'poster' && media.posterior != null) {
    const image = media.imagem
    if (!eligiblePoster(image, relationID(media.regional_id), media.publicado)) deny()
    if ((media.versao_atual && (!image?.versao || image.versao !== media.poster_versao_id)) ||
        (image?.versao_atual && !image.arquivos)) throw new APIError('Versão do pôster indisponível.', 404)
    proof = image?.arquivos?.otimizado
    legacyKey = image.otimizado
    ownerUUID = image!.uuid
  }
  const key = proof?.chave ?? (!media.versao_atual ? legacyKey : null)
  const prefix = `privado/derivados/${ownerUUID}/`
  if (!key?.startsWith(prefix) || !/^[1-9][0-9]*\/(?:otimizado|miniatura|poster)$/.test(key.slice(prefix.length))) {
    throw new APIError('Arquivo indisponível.', 404)
  }
  const range = req.headers.get('range') ?? undefined
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw new APIError('Faixa inválida.', 416)
  const object = await fetchMediaObject(mediaPool(req.payload), key, range, proof).catch((error: unknown) => {
    if (error instanceof Error && error.name === 'InvalidRange') throw new APIError('Faixa inválida.', 416)
    throw new APIError('Arquivo indisponível.', 404)
  })
  if (!object.Body) throw new APIError('Arquivo indisponível.', 404)
  const stream = object.Body.transformToWebStream()
  const size = range ? Number(object.ContentRange?.split('/')[1]) : object.ContentLength
  if (proof && size !== proof.tamanho) {
    await stream.cancel().catch(() => undefined)
    throw new APIError('Arquivo indisponível.', 404)
  }
  const headers = new Headers({
    'X-Versao-Previa': media.versao_atual ? 'confirmada' : 'legada',
    'X-Identidade-Fisica': object.identity ? 'fixada' : 'legada',
    'Content-Type': media.tipo === 'video' && kind === 'otimizado' ? 'video/mp4' : 'image/webp',
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes',
  })
  if (object.ContentLength !== undefined) headers.set('Content-Length', String(object.ContentLength))
  if (object.ContentRange) headers.set('Content-Range', object.ContentRange)
  return new Response(stream, { headers, status: object.ContentRange ? 206 : 200 })
}

async function listUses(req: PayloadRequest) {
  const media = await scopedMedia(req)
  const user = actor(req)
  const { rows } = await mediaPool(req.payload).query(`
    SELECT u.id,u.entidade,u.registro,u.contexto,u.item,u.versao,a.estado
    FROM midias_uso_atual u,LATERAL public.poc_estado_uso_midia(u.id,'site_institucional') a
    WHERE u.midia_id=$1 AND ($2 OR (u.entidade NOT IN ('filantropia','diretoria') AND u.regional_id=$3))
    ORDER BY u.entidade,u.registro,u.contexto,u.item
  `, [media.id, user?.perfil === 'geral', relationID(user?.regional) ?? null])
  return Response.json({ utilizacoes: rows }, { headers: { 'Cache-Control': 'no-store' } })
}

async function authorizeUse(req: PayloadRequest) {
  const media = await scopedMedia(req)
  const use = req.routeParams?.uso
  const data = await body(req, ['finalidade'])
  if (!useID(use) || !['site_institucional','uso_administrativo'].includes(String(data.finalidade))) {
    throw new APIError('Informe utilização e finalidade válidas.', 400)
  }
  const transaction = await req.payload.db.beginTransaction()
  if (transaction == null) throw new APIError('A autorização exige transação.', 409)
  req.transactionID = transaction
  try {
    const trx = await session(req)
    if (!trx) deny()
    const { rows: [target] } = await trx.execute(sql`
      SELECT id FROM midias_uso_atual WHERE id=${use} AND midia_id=${media.id} AND entidade<>'filantropia'
    `)
    if (!target) deny()
    const autorizacao = await grantUse(req, use, String(data.finalidade))
    await req.payload.db.commitTransaction(transaction)
    return Response.json({ autorizacao }, { status: 201, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    await req.payload.db.rollbackTransaction(transaction)
    throw error
  } finally {
    delete req.transactionID
  }
}

export const mediaEndpoints: Endpoint[] = [
  { method: 'get', path: '/consumo', handler: mediaConsumption },
  { method: 'post', path: '/reserva', handler: reserve },
  { method: 'put', path: '/:uuid/envio', handler: upload },
  { method: 'get', path: '/:uuid/processamento', handler: processingStatus },
  { method: 'post', path: '/:uuid/repetir', handler: retry },
  { method: 'post', path: '/:uuid/publicar', handler: publish },
  { method: 'post', path: '/:uuid/retirar-aprovacao', handler: withdrawApproval },
  { method: 'post', path: '/:uuid/poster', handler: poster },
  { method: 'get', path: '/:uuid/utilizacoes', handler: listUses },
  { method: 'post', path: '/:uuid/utilizacoes/:uso/autorizar', handler: authorizeUse },
  { method: 'get', path: '/:uuid/versao-atual', handler: readVersion },
  { method: 'post', path: '/:uuid/reconciliar-versao', handler: reconcileVersion },
  { method: 'post', path: '/:uuid/reconciliar-objetos', handler: reconcileObjects },
  { method: 'post', path: '/:uuid/reaproveitar-diretoria', handler: reusePhoto },
  { method: 'post', path: '/:uuid/arquivar', handler: archiveMedia(true) },
  { method: 'post', path: '/:uuid/desarquivar', handler: archiveMedia(false) },
  { method: 'get', path: '/:uuid/arquivamento', handler: archiveStatus },
  { method: 'get', path: '/:uuid/arquivo/:arquivo', handler: download },
]
