import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { adminConfig } from '../src/config.ts'

const root = new URL('../', import.meta.url)
const nextEnvFiles = ['.env', '.env.local', '.env.development', '.env.development.local',
  '.env.production', '.env.production.local', '.env.test', '.env.test.local']

if (nextEnvFiles.some(file => existsSync(new URL(file, root)))) {
  throw new Error('Remova os arquivos .env carregados pelo Next.js. Use .env.poc em DEV ou variáveis do processo.')
}

const databaseToolCredentials = ['DATABASE_MIGRATION_URL', 'POC_DATABASE_ADMIN_URL', 'POC_FIXTURE_DATABASE_URL', 'POC_RECOVERY_DATABASE_URL',
  'POC_RECOVERY_INVALID_TEST_URL', 'POC_RECOVERY_JOURNAL_TEST_URL']
for (const name of databaseToolCredentials) delete process.env[name]

const localEnv = new URL('.env.poc', root)
if ((process.env.ADMIN_ENV === undefined || process.env.ADMIN_ENV === 'dev') && existsSync(localEnv)) {
  const source = readFileSync(localEnv, 'utf8')
  const local = parseEnv(source)
  const declarations = source.match(/^[\t ]*(?:export[\t ]+)?ADMIN_ENV[\t ]*=/gm)
  if (local.ADMIN_ENV !== 'dev' || declarations?.length !== 1) {
    throw new Error('.env.poc deve declarar ADMIN_ENV=dev uma única vez.')
  }
  for (const [key, value] of Object.entries(local)) {
    if (!databaseToolCredentials.includes(key)) process.env[key] ??= value
  }
}

adminConfig()
await import('../node_modules/next/dist/bin/next')
