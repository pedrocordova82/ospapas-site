import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Payload } from 'payload'
import sharp from 'sharp'
import { assertDisposableDatabase } from '../src/experimental.ts'
import { mediaPool } from '../src/media/model.ts'
import { fileKey, hash, jsonBytes, sections, validateSnapshot, type Release } from '../src/publication/contract.ts'
import { stableID, type PendingRow } from '../src/publication/projection.ts'
import { readSnapshot } from '../src/publication/releases.ts'
import type { ReleaseStore } from '../src/publication/store.ts'

export async function seedLegacyPeople(
  payload: Payload, store: ReleaseStore,
  { member, unit, directors }: { member: number; unit: number; directors: number[] },
) {
  const portrait = await sharp({ create: { width: 32, height: 24, channels: 3, background: 'navy' } }).webp().toBuffer()
  const asset = `midias/${hash(portrait)}.webp`
  const cover = { arquivo: asset, alt: 'Retrato nacional no fundo azul' }
  const publicMember = stableID('membros', member)
  const publicDirectors = directors.map(id => stableID('diretoria', id))
  const memberRow = { id: publicMember, regional: stableID('sedes', unit), nome: 'Membro legado da unidade', patente: 'Cardeal' }
  const directorRows = publicDirectors.map((id, index) => ({
    id, regional: null, nome: `Diretoria legada ${index + 1}`, capa: cover,
  }))
  const release = await seedLegacyRelease(payload, store, [
    { colecao: 'membros', sourceId: member, id: publicMember, unidade: unit, dado: memberRow },
    ...directors.map((sourceId, index) => ({
      colecao: 'diretoria' as const, sourceId, id: publicDirectors[index], dado: directorRows[index],
    })),
  ], [{ key: asset, bytes: portrait, mime: 'image/webp' }])
  return { release, asset, publicMember, publicDirectors }
}

export async function seedLegacyRelease(
  payload: Payload, store: ReleaseStore, registros: PendingRow[],
  assets: { key: string; bytes: Buffer; mime: string }[] = [],
) {
  // Instala estado legado apenas em namespaces de integração. Os testes seguintes usam a API e o worker reais.
  await assertDisposableDatabase()
  assert.equal(store.environment, 'dev')
  const current = await store.pointer()
  assert.ok(current?.value.linhagem && current.value.revisao !== undefined && !current.value.bloqueio)
  const snapshot = await readSnapshot(store, current.value.ativa)
  for (const row of registros) {
    assert.ok(row.dado)
    switch (row.colecao) {
      case 'agenda': snapshot.agenda.push(row.dado as typeof snapshot.agenda[number]); break
      case 'eventos': snapshot.eventos.push(row.dado as typeof snapshot.eventos[number]); break
      case 'membros': snapshot.membros.push(row.dado as typeof snapshot.membros[number]); break
      case 'diretoria': snapshot.diretoria.push(row.dado as typeof snapshot.diretoria[number]); break
      default: assert.fail('O fixture é exclusivo de seções legadas.')
    }
  }
  const media = validateSnapshot(snapshot, current.value.revogados)
  const id = randomUUID()
  const pool = mediaPool(payload)
  const { rows: [operator] } = await pool.query('SELECT id FROM users WHERE email = $1 AND perfil = \'geral\' AND ativo', [process.env.POC_ADMIN_EMAIL])
  assert.ok(operator)
  const intent = { acao: 'publicar', registros }
  const { rows: [job] } = await pool.query<{ id: number; created_at: Date }>(`
    INSERT INTO publicacoes (chave, assinatura, release, ambiente, operador, estado, pedido)
    VALUES ($1,$2,$3,'dev',$4,'publicado',$5) RETURNING id, created_at
  `, [randomUUID(), hash(jsonBytes(intent)), id, operator.id, intent])
  assert.ok(job.id > current.value.ativa.sequencia)

  for (const asset of assets) await store.putImmutable('media', asset.key, asset.bytes, asset.mime)
  const refs = await Promise.all(sections.map(async section => {
    const bytes = jsonBytes({ versao: 1, release: id, dados: snapshot[section] })
    await store.putImmutable('releases', fileKey(id, section), bytes, 'application/json')
    return [section, { checksum: hash(bytes), tamanho: bytes.length }] as const
  }))
  const release: Release = {
    versao: 1, ambiente: 'dev', id, sequencia: job.id, solicitadoEm: job.created_at.toISOString(),
    arquivos: Object.fromEntries(refs) as Release['arquivos'], midias: media,
  }
  const bytes = jsonBytes(release)
  await store.putImmutable('releases', fileKey(id, 'manifest'), bytes, 'application/json')
  await store.activate(jsonBytes({
    ...current.value, ativa: { id, sequencia: job.id, checksum: hash(bytes) },
    anteriores: [current.value.ativa, ...current.value.anteriores].slice(0, 3),
    geracao: randomUUID(), revisao: current.value.revisao + 1, ativadaEm: job.created_at.toISOString(),
  }), current.etag)
  return id
}

export async function seedLegacyActivities(
  payload: Payload, store: ReleaseStore,
  { agenda, event, unit, cover, video }: { agenda: number; event: number; unit: number; cover: Buffer; video: Buffer },
) {
  const agendaID = stableID('agenda', agenda)
  const eventID = stableID('eventos', event)
  const regional = stableID('sedes', unit)
  const key = `midias/${hash(cover)}.webp`
  const footage = `midias/${hash(video)}.mp4`
  const image = { arquivo: key, alt: 'Capa legada do evento fictício' }
  const release = await seedLegacyRelease(payload, store, [
    { colecao: 'agenda', sourceId: agenda, id: agendaID, unidade: unit,
      dado: { id: agendaID, regional, titulo: 'Agenda legada Brasília' } },
    { colecao: 'eventos', sourceId: event, id: eventID, unidade: unit,
      dado: { id: eventID, regional, titulo: 'Evento regional fictício', capa: image, video: { arquivo: footage, poster: image } } },
  ], [{ key, bytes: cover, mime: 'image/webp' }, { key: footage, bytes: video, mime: 'video/mp4' }])
  return { release, key, footage }
}
