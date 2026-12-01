import { type PostgresAdapter } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { assertDisposableDatabase } from '../src/experimental.ts'

export async function fixtureDatabase(variable = 'POC_FIXTURE_DATABASE_URL') {
  const runtime = await assertDisposableDatabase()
  const fixture = await assertDisposableDatabase(process.env[variable] ?? '')
  if (fixture.hostname !== runtime.hostname || fixture.port !== runtime.port ||
      fixture.pathname !== runtime.pathname || fixture.username === runtime.username) {
    throw new Error('O fixture requer identidade separada e o mesmo banco descartável.')
  }
  return fixture
}

export async function connectFixture(payload: Payload, variable?: string) {
  const database = await fixtureDatabase(variable)
  const { pg } = payload.db as unknown as PostgresAdapter
  const client = new pg.Client({ connectionString: database.href })
  await client.connect()
  return client
}
