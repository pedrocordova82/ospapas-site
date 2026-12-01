import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import type { PayloadRequest } from 'payload'
import { postgresURL } from '../config.ts'
import { mediaPool } from '../media/model.ts'

export type DatabaseClient = Pick<ReturnType<typeof mediaPool>, 'query'>

export async function session(req: PayloadRequest) {
  const id = await req.transactionID
  if (id == null) return
  return (req.payload.db as typeof req.payload.db & Pick<PostgresAdapter, 'sessions'>).sessions[String(id)]?.db
}

export async function activeUnit(req: PayloadRequest, id: number) {
  const transaction = await session(req)
  const result = transaction
    ? await transaction.execute(sql`SELECT (ativo AND elegivel) AS ativo FROM regionais WHERE id = ${id}`)
    : await mediaPool(req.payload).query('SELECT (ativo AND elegivel) AS ativo FROM regionais WHERE id = $1', [id])
  return result.rows[0]?.ativo === true
}

export async function assertOperational(client: DatabaseClient) {
  const { rows: [state] } = await client.query('SELECT bloqueado FROM poc_recovery_guard WHERE id = 1')
  if (state?.bloqueado !== false) throw new Error('Banco em quarentena de recuperação.')
}

export function requireDirectConnection() {
  const database = postgresURL(process.env.DATABASE_URL)
  if (database.hostname.includes('-pooler') || process.env.POC_PG_CONNECTION_MODE === 'transaction' ||
      database.searchParams.get('pgbouncer') === 'true') {
    throw new Error('Esta operação exige uma conexão PostgreSQL direta.')
  }
}
