import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { getPayload, type Payload } from 'payload'
import { assertDisposableDatabase } from '../src/experimental.ts'
import { mediaPool } from '../src/media/model.ts'
import { migrationNames } from '../src/migrations/manifest.ts'
import { postgres, query } from '../src/security/recovery-db.ts'

const exec = promisify(execFile)
const root = new URL('../', import.meta.url)
let payload: Payload
let dir: string
let source: URL
let owner: URL

async function fixture(suffix: string) {
  const runtime = new URL(source)
  const migrator = new URL(owner)
  runtime.pathname = migrator.pathname = `/ospapas_poc_${suffix}`
  await assertDisposableDatabase(runtime.href)
  await assertDisposableDatabase(migrator.href)
  return { runtime, migrator }
}

function migrate(runtime = source, migrator = owner, vars: Partial<NodeJS.ProcessEnv> = {}) {
  return exec(process.execPath, ['src/migrate-db.ts'], {
    cwd: root, timeout: 25_000,
    env: { ...process.env, DATABASE_URL: runtime.href, DATABASE_MIGRATION_URL: migrator.href, ...vars },
  })
}

function startup(runtime: URL) {
  return exec(process.execPath, ['--input-type=module', '-e', `
    const { getPayload } = await import('payload')
    const { default: config } = await import('./src/payload.config.ts')
    try {
      const payload = await getPayload({ config })
      await payload.destroy()
      await payload.db.pool.end()
    } catch (error) {
      console.error(error.message)
      process.exit(1)
    }
  `], { cwd: root, timeout: 15_000, env: { ...process.env, DATABASE_URL: runtime.href } })
}

before(async () => {
  source = await assertDisposableDatabase()
  owner = await assertDisposableDatabase(process.env.DATABASE_MIGRATION_URL ?? '')
  assert.notEqual(source.username, owner.username)
  assert.equal(source.pathname, '/ospapas_poc_database')
  assert.equal(owner.pathname, source.pathname)
  dir = await mkdtemp(join(tmpdir(), 'ospapas-migrate-teste-'))
})

after(async () => {
  await payload?.destroy()
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('banco vazio recusa runtime antes das migrações e não recebe DDL', async () => {
  await assert.rejects(startup(source), /estruturas e migrações exigidas/)
  const run = await postgres(owner, dir)
  assert.equal(await query(run, "SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace"), '0')
  await rm(join(dir, 'pgpass'))
})

test('migrações concorrentes em base vazia registram uma execução por versão', async () => {
  const results = await Promise.all([migrate(), migrate()])
  assert.equal(results.filter(result => result.stdout.includes('Migrated:')).length, 1)
  const { default: config } = await import('../src/payload.config.ts')
  payload = await getPayload({ config })
  const pool = mediaPool(payload)
  const result = await pool.query('SELECT name, batch::integer AS batch FROM payload_migrations ORDER BY id')
  assert.deepEqual(result.rows, migrationNames.map(name => ({ name, batch: 1 })))
  const { rows: [schema] } = await pool.query(`SELECT
    (SELECT count(*)::integer FROM pg_trigger WHERE tgname IN
      ('poc_security_barrier','poc_security_no_removal','poc_keep_audit','poc_audit')) AS triggers,
    to_regclass('public.poc_security_pending') IS NOT NULL AS indice`)
  assert.deepEqual(schema, { triggers: 17, indice: true })
})

test('papel normal escreve conteúdo e acrescenta auditoria, e reexecução preserva o dado', async () => {
  const unit = await payload.create({
    collection: 'regionais', data: { nome: 'Unidade fictícia', tipo: 'regional', slug: 'unidade-migrada' },
    overrideAccess: true,
  })
  const { stdout } = await migrate()
  assert.doesNotMatch(stdout, /Migrated:/)
  assert.equal((await payload.findByID({ collection: 'regionais', id: unit.id })).slug, 'unidade-migrada')
  const { rows } = await mediaPool(payload).query("SELECT registro FROM poc_audit WHERE entidade = 'regionais'")
  assert.deepEqual(rows, [{ registro: String(unit.id) }])
})

test('privilégios reais do runtime recusam DDL, remoção, alteração de provas e troca de papel', async () => {
  const pool = mediaPool(payload)
  const { rows: [{ schemaOwner }] } = await pool.query(
    `SELECT pg_get_userbyid(relowner) AS "schemaOwner" FROM pg_class WHERE oid = 'public.users'::regclass`,
  )
  const role = (value: string) => '"' + value.replaceAll('"', '""') + '"'
  const restorer = new URL(process.env.POC_RECOVERY_DATABASE_URL ?? '').username
  for (const statement of [
    'CREATE TABLE public.fixture_ddl (id integer)', 'CREATE TEMP TABLE fixture_ddl (id integer)',
    'ALTER TABLE public.users DISABLE TRIGGER poc_security_barrier', 'DROP TABLE public.poc_security_effects',
    'DELETE FROM public.publicacoes', 'UPDATE public.poc_audit SET resultado = resultado', 'DELETE FROM public.poc_audit', 'TRUNCATE public.poc_audit',
    'UPDATE public.poc_security_intents SET estado = estado', 'DELETE FROM public.poc_security_effects',
    'UPDATE public.poc_recovery_guard SET bloqueado = FALSE', 'DELETE FROM public.payload_migrations',
    'SELECT * FROM ospapas_private.coordination_key',
    'SET ROLE ' + role(schemaOwner), 'SET ROLE ' + role(restorer),
  ]) {
    await assert.rejects(pool.query(statement), { code: '42501' }, statement)
  }
  await assert.rejects(pool.query('SELECT public.poc_security_apply($1, $2)', [
    '["init","35f5288a-8b75-4969-93b2-461d3135609f"]', '0'.repeat(64),
  ]), { code: '42501' })
})

test('runtime recusa estrutura alterada mesmo com histórico completo', async () => {
  const scratch = await mkdtemp(join(dir, 'missing-'))
  const run = await postgres(owner, scratch)
  await query(run, 'ALTER TABLE public.users DISABLE TRIGGER poc_security_barrier')
  try {
    await assert.rejects(startup(source), /estruturas e migrações exigidas/)
    assert.equal(await query(run, `SELECT tgenabled FROM pg_trigger
      WHERE tgrelid = 'public.users'::regclass AND tgname = 'poc_security_barrier'`), 'D')
  } finally {
    await query(run, 'ALTER TABLE public.users ENABLE TRIGGER poc_security_barrier')
  }
})

test('falha de migração reverte o lote em curso e permite retomar as versões restantes', async () => {
  const { runtime, migrator } = await fixture('failure')
  const scratch = await mkdtemp(join(dir, 'failure-'))
  const run = await postgres(migrator, scratch)
  await query(run, 'CREATE SCHEMA fixture_failure; CREATE EXTENSION pgcrypto WITH SCHEMA fixture_failure')
  await assert.rejects(migrate(runtime, migrator), { code: 1 })
  assert.equal(await query(run, "SELECT count(*) FROM payload_migrations"), '2')
  assert.equal(await query(run, "SELECT to_regnamespace('ospapas_private') IS NULL"), 't')
  assert.equal(await query(run,
    "SELECT has_database_privilege('ospapas_runtime', current_database(), 'TEMP')"), 't')
  await assert.rejects(startup(runtime), /estruturas e migrações exigidas/)
  await query(run, 'DROP EXTENSION pgcrypto; DROP SCHEMA fixture_failure')
  await migrate(runtime, migrator)
  assert.equal(await query(run, "SELECT count(*) FROM payload_migrations"), '3')
  await startup(runtime)
})

test('base sem histórico preserva dados da PoC e destino ambíguo é recusado', async () => {
  const { runtime, migrator } = await fixture('legacy')
  const scratch = await mkdtemp(join(dir, 'legacy-'))
  const run = await postgres(migrator, scratch)
  await query(run, "CREATE TABLE public.fixture_legado (id integer); INSERT INTO public.fixture_legado VALUES (7)")
  await assert.rejects(migrate(runtime, migrator), /sem histórico versionado/)
  assert.equal(await query(run, 'SELECT id FROM public.fixture_legado'), '7')
  assert.equal(await query(run, "SELECT to_regclass('public.payload_migrations') IS NULL"), 't')
  await query(run, "COMMENT ON DATABASE ospapas_poc_legacy IS NULL")
  try {
    await assert.rejects(migrate(runtime, migrator), (error: Error & { stdout?: string }) =>
      error.stdout?.includes('não confirmou a marca de banco descartável') === true)
    assert.equal(await query(run, 'SELECT id FROM public.fixture_legado'), '7')
  } finally {
    await query(run, "COMMENT ON DATABASE ospapas_poc_legacy IS 'ospapas-poc-disposable'")
  }
  await assert.rejects(migrate(source, source), /identidade de migração separada/)
  await assert.rejects(migrate(source, migrator), /mesmo banco descartável/)
  for (const ADMIN_ENV of ['hml', 'prd']) {
    await assert.rejects(migrate(source, owner, { ADMIN_ENV }), /somente em ADMIN_ENV=dev/)
  }
})
