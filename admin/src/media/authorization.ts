import { publicationEnvironment } from '../publication/store.ts'
import { securitySuspended } from '../security/coordination.ts'
import { type DatabaseClient } from '../security/database.ts'
import type { Media } from './model.ts'

// Usar a autoridade da solicitação mais recente sem trocar a autoria do envio.
export const processingAuthority = `EXISTS (
  SELECT FROM users
  WHERE id = coalesce(midias.operador_processamento, CASE WHEN midias.tentativa = 0 THEN midias.operador END)
    AND ativo AND (perfil = 'geral' OR (perfil = 'regional' AND regional_id = midias.regional_id))
)`

export async function lockProcessingAuthority(client: DatabaseClient, row: Media) {
  const { rows: [account] } = await client.query(
    'SELECT perfil, ativo, regional_id FROM users WHERE id = $1 FOR SHARE',
    [row.operador_processamento],
  )
  if (account?.ativo !== true || (account.perfil !== 'geral' &&
      (account.perfil !== 'regional' || row.regional_id == null || account.regional_id !== row.regional_id))) return false

  if (row.regional_id != null) {
    const { rows: [unit] } = await client.query(
      'SELECT ativo, elegivel FROM regionais WHERE id = $1 FOR SHARE', [row.regional_id],
    )
    if (unit?.ativo !== true || (account.perfil === 'regional' && unit.elegivel !== true)) return false
  }
  return !await securitySuspended(client, publicationEnvironment())
}
