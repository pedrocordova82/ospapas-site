import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { disposableDatabaseURL, requireExperimentalEnvironment } from './config.ts'
import { postgres, query } from './security/recovery-db.ts'

export const experimentalBootstrap = Symbol('primeira conta experimental')

export const disposableDatabaseIdentityQuery = `SELECT datname || ':' ||
  coalesce(pg_catalog.shobj_description(oid, 'pg_database'), '') AS identity
  FROM pg_catalog.pg_database
  WHERE datname = pg_catalog.current_database() AND pg_catalog.inet_server_addr() IN ('127.0.0.1', '::1')`

export function assertDisposableDatabaseIdentity(database: URL, identity: unknown) {
  if (identity !== `${database.pathname.slice(1)}:ospapas-poc-disposable`) {
    throw new Error('O PostgreSQL não confirmou a marca de banco descartável.')
  }
}

export async function assertDisposableDatabase(input = process.env.DATABASE_URL) {
  requireExperimentalEnvironment()
  const database = disposableDatabaseURL(input)
  const dir = await mkdtemp(join(tmpdir(), 'ospapas-destino-'))
  try {
    const run = await postgres(database, dir)
    assertDisposableDatabaseIdentity(database, await query(run, disposableDatabaseIdentityQuery))
    return database
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
