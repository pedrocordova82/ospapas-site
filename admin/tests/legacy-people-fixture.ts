import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Payload } from 'payload'
import sharp from 'sharp'
import { assertDisposableDatabase } from '../src/experimental.ts'
import { mediaPool } from '../src/media/model.ts'
import { fileKey, hash, jsonBytes, sections, validateSnapshot, type Release } from '../src/publication/contract.ts'
import { stableID } from '../src/publication/projection.ts'
import { readSnapshot } from '../src/publication/releases.ts'
import type { ReleaseStore } from '../src/publication/store.ts'

export async function seedLegacyPeople(
  payload: Payload, store: ReleaseStore,
  { member, unit, directors }: { member: number; unit: number; directors: number[] },
) {
  // Instala estado legado apenas em namespaces de integração. Os testes seguintes usam a API e o worker reais.
  await assertDisposableDatabase()
  assert.equal(store.environment, 'dev')
  const current = await store.pointer()
  assert.ok(current?.value.linhagem && current.value.revisao !== undefined && !current.value.bloqueio)
  const snapshot = await readSnapshot(store, current.value.ativa)
  const portrait = await sharp({ create: { width: 32, height: 24, channels: 3, background: 'navy' } }).webp().toBuffer()
  const asset = `midias/${hash(portrait)}.webp`
  const cover = { arquivo: asset, alt: 'Retrato nacional no fundo azul' }
  const publicMember = stableID('membros', member)
  const publicDirectors = directors.map(id => stableID('diretoria', id))
  const memberRow = { id: publicMember, regional: stableID('sedes', unit), nome: 'Membro legado da unidade', patente: 'Cardeal' }
  const directorRows = publicDirectors.map((id, index) => ({
    id, regional: null, nome: `Diretoria legada ${index + 1}`, capa: cover,
  }))
  snapshot.membros.push(memberRow)
  snapshot.diretoria.push(...directorRows)
  const media = validateSnapshot(snapshot, current.value.revogados)
  const id = randomUUID()
  const pool = mediaPool(payload)
  const { rows: [operator] } = await pool.query('SELECT id FROM users WHERE email = $1 AND perfil = \'geral\' AND ativo', [process.env.POC_ADMIN_EMAIL])
  assert.ok(operator)
  const intent = { acao: 'publicar', registros: [
    { colecao: 'membros', sourceId: member, id: publicMember, unidade: unit, dado: memberRow },
    ...directors.map((sourceId, index) => ({
      colecao: 'diretoria', sourceId, id: publicDirectors[index], dado: directorRows[index],
    })),
  ] }
  const { rows: [job] } = await pool.query<{ id: number; created_at: Date }>(`
    INSERT INTO publicacoes (chave, assinatura, release, ambiente, operador, estado, pedido)
    VALUES ($1,$2,$3,'dev',$4,'publicado',$5) RETURNING id, created_at
  `, [randomUUID(), hash(jsonBytes(intent)), id, operator.id, intent])
  assert.ok(job.id > current.value.ativa.sequencia)

  await store.putImmutable('media', asset, portrait, 'image/webp')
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
  return { release: id, asset, publicMember, publicDirectors }
}
