import { unitPublicationIssue } from '../access/organization.ts'
import { relationID } from '../access/policies.ts'
import type { mediaPool } from '../media/model.ts'
import { isSection, type Section } from './contract.ts'
import type { Intent } from './projection.ts'

type Client = Pick<ReturnType<typeof mediaPool>, 'query'>
type Account = { id: number; perfil: string; ativo: boolean; regional_id: number | null }
export type PublicationRequest = { id: number; release: string; ambiente: string; operador: number | string; pedido: Intent }

const tables: Record<Section, string> = {
  sedes: 'regionais', membros: 'membros', agenda: 'agenda', eventos: 'eventos', diretoria: 'diretoria',
}

function activeAdministrator(account: Account | undefined): account is Account {
  return account?.ativo === true &&
    (account.perfil === 'geral' || (account.perfil === 'regional' && relationID(account.regional_id) !== undefined))
}

export async function publicationRefusal(
  client: Client,
  { id, release, ambiente, operador, pedido }: PublicationRequest,
  { lock = false, requester }: { lock?: boolean; requester?: number } = {},
) {
  const operatorID = relationID(operador)
  if (!operatorID) return 'autorizacao_revogada'
  const share = lock ? 'FOR SHARE' : ''
  if (pedido.acao === 'revogar_midia') {
    const { rows: [registered] } = await client.query<{ responsavel: number | null }>(`
      SELECT t.responsavel FROM midias_revogacoes r LEFT JOIN midias_retomadas t
        ON t.operacao=r.id AND t.execucao=$2 AND t.ambiente=$3
      WHERE r.id=$1 AND (r.escopo->>'operador')::integer=$4
    `, [pedido.operacao ?? release, id, ambiente, operatorID])
    if (!registered || (pedido.operacao && !registered.responsavel)) return 'autorizacao_revogada'
    const effective = registered.responsavel ?? operatorID
    const { rows: generals } = await client.query<Account>(`
      SELECT id FROM users WHERE id=ANY($1::integer[]) AND ativo AND perfil='geral' ORDER BY id ${share}
    `, [[effective, requester ?? effective]])
    if (!generals.some(account => account.id === effective) ||
        !generals.some(account => account.id === (requester ?? effective))) return 'autorizacao_revogada'
    return
  }
  const { rows: accounts } = await client.query<Account>(`
    SELECT id, perfil, ativo, regional_id FROM users WHERE id = ANY($1::integer[]) ORDER BY id ${share}
  `, [[operatorID, requester ?? operatorID]])
  const operator = accounts.find(account => account.id === operatorID)
  const caller = accounts.find(account => account.id === (requester ?? operatorID))
  if (!activeAdministrator(operator) || !activeAdministrator(caller) ||
      (caller.id !== operatorID && caller.perfil !== 'geral')) return 'autorizacao_revogada'
  if (operator.perfil === 'regional') {
    const { rows: [unit] } = await client.query(`SELECT (ativo AND elegivel) AS ativo FROM regionais WHERE id = $1 ${share}`, [operator.regional_id])
    if (unit?.ativo !== true) return 'autorizacao_revogada'
  }

  if (pedido.acao === 'restaurar' || pedido.acao === 'revogar') {
    if (operator.perfil !== 'geral' || caller.perfil !== 'geral') return 'autorizacao_revogada'
    return
  }
  if (pedido.acao !== 'publicar') return 'autorizacao_revogada'

  for (const record of pedido.registros) {
    const section = record.colecao
    if (!isSection(section)) return 'registro_alterado'
    const hasRegion = section !== 'sedes' && section !== 'diretoria'
    const { rows: [source] } = await client.query<{ ativo: boolean; regional: number | null; pagina_propria: boolean | null }>(`
      SELECT ativo, ${hasRegion ? 'regional_id' : 'null'} AS regional,
        ${section === 'sedes' ? 'pagina_propria' : 'null'} AS pagina_propria
      FROM ${tables[section]} WHERE id = $1 ${share}
    `, [record.sourceId])
    if (section === 'sedes' && record.dado && unitPublicationIssue({
      ...record.dado, paginaPropria: source?.pagina_propria, altNoUso: record.altCapa,
    }, record.capa)) return 'unidade_invalida'
    if (!source) return 'registro_alterado'
    const owner = section === 'sedes' ? record.sourceId : relationID(source.regional)
    if (operator.perfil === 'regional' && (section === 'diretoria' || owner !== relationID(operator.regional_id))) {
      return 'autorizacao_revogada'
    }
    if (owner !== record.unidade || source.ativo !== Boolean(record.dado)) return 'registro_alterado'
    if (!record.dado) continue
    if (section !== 'sedes') return 'contrato_publico_incompativel'
    const { rows } = await client.query(`
      SELECT m.ativo FROM regionais_representantes r JOIN membros m ON m.id = r.membro_id
      WHERE r._parent_id = $1 ORDER BY m.id ${lock ? 'FOR SHARE OF m' : ''}
    `, [record.sourceId])
    if (rows.some(member => member.ativo !== true)) return 'representante_inativo'
  }
}
