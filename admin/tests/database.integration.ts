import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { getPayload, type Payload } from 'payload'
import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { assertDisposableDatabase } from '../src/experimental.ts'
import { mediaPool } from '../src/media/model.ts'
import { migrationNames } from '../src/migrations/manifest.ts'
import { securityProof } from '../src/security/database-proof.ts'
import { fixtureDatabase } from './fixture-db.ts'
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

async function applyLegacy(runtime: URL, migrator: URL, count: number) {
  await exec(process.execPath, ['--input-type=module', '-e', `
    const { getPayload } = await import('payload')
    const { createConfig } = await import('./src/payload.config.ts')
    const { adminConfig } = await import('./src/config.ts')
    const { migrations } = await import('./src/migrations/index.ts')
    const config = createConfig({ ...adminConfig(), database: new URL(process.env.DATABASE_MIGRATION_URL) })
    const payload = await getPayload({ config, disableOnInit: true })
    await payload.db.migrate({ migrations: migrations.slice(0, Number(process.env.FIXTURE_MIGRATIONS)) })
    await payload.destroy()
    await payload.db.pool.end()
  `], { cwd: root, timeout: 25_000, env: {
    ...process.env, DATABASE_URL: runtime.href, DATABASE_MIGRATION_URL: migrator.href, FIXTURE_MIGRATIONS: String(count),
  } })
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
  assert.deepEqual(schema, { triggers: 25, indice: true })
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
    'UPDATE public.midias SET versao_atual=NULL', 'DELETE FROM public.midias_versoes', 'TRUNCATE public.midias_versoes', 'DELETE FROM public.patentes', 'DELETE FROM public.categorias_atividades', 'TRUNCATE public.eventos_galeria', 'TRUNCATE public.patentes', 'DELETE FROM public.publicacoes', 'UPDATE public.poc_audit SET resultado = resultado', 'DELETE FROM public.poc_audit', 'TRUNCATE public.poc_audit',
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
  assert.equal(await query(run, "SELECT count(*) FROM payload_migrations"), String(migrationNames.length))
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

test('startup verifica concessões diretas, papéis acessíveis e ownership', async () => {
  const admin = await fixtureDatabase('POC_DATABASE_ADMIN_URL')
  const run = await postgres(admin, await mkdtemp(join(dir, 'roles-')))
  const identifier = (value: string) => '"' + decodeURIComponent(value).replaceAll('"', '""') + '"'
  const login = identifier(source.username)
  const migrator = identifier(owner.username)
  const databaseName = identifier(source.pathname.slice(1))
  await query(run, 'CREATE ROLE fixture_intermediario; CREATE ROLE fixture_admin CREATEDB; CREATE SCHEMA fixture_schema')
  try {
    await query(run, 'GRANT fixture_admin TO fixture_intermediario')
    const cases = [
      [`GRANT CREATE ON DATABASE ${databaseName} TO ${login}`, `REVOKE CREATE ON DATABASE ${databaseName} FROM ${login}`],
      [`GRANT CREATE ON SCHEMA fixture_schema TO ${login}`, `REVOKE CREATE ON SCHEMA fixture_schema FROM ${login}`],
      [`GRANT fixture_intermediario TO ${login} WITH INHERIT FALSE, SET TRUE`, `REVOKE fixture_intermediario FROM ${login}`],
      [`GRANT pg_write_all_data TO ${login}`, `REVOKE pg_write_all_data FROM ${login}`],
      [`GRANT ${migrator} TO ${login} WITH INHERIT FALSE, SET TRUE`, `REVOKE ${migrator} FROM ${login}`],
      [`GRANT fixture_intermediario TO ${login} WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`, `REVOKE fixture_intermediario FROM ${login}`],
      [`ALTER TABLE public.poc_security_effects OWNER TO ${login}`, `ALTER TABLE public.poc_security_effects OWNER TO ${migrator}`],
    ]
    for (const [grant, remove] of cases) {
      await query(run, grant)
      try {
        await assert.rejects(startup(source), /papel de runtime com privilégios restritos/, grant)
      } finally {
        await query(run, remove)
      }
    }
    await startup(source)
  } finally {
    await query(run, 'DROP SCHEMA fixture_schema; DROP ROLE fixture_intermediario; DROP ROLE fixture_admin')
  }
})

test('histórico completo não mascara coluna, índice ou função incompatíveis', async () => {
  const run = await postgres(owner, await mkdtemp(join(dir, 'structure-')))
  const cases = [
    ['ALTER TABLE poc_audit RENAME COLUMN resultado TO resultado_fixture',
      'ALTER TABLE poc_audit RENAME COLUMN resultado_fixture TO resultado'],
    ['DROP INDEX poc_security_pending; CREATE UNIQUE INDEX poc_security_pending ON poc_security_intents (ambiente) WHERE estado = \'abortada\'',
      'DROP INDEX poc_security_pending; CREATE UNIQUE INDEX poc_security_pending ON poc_security_intents (ambiente) WHERE estado = \'pendente\''],
    ['ALTER FUNCTION poc_security_witness(text,text) SECURITY INVOKER',
      'ALTER FUNCTION poc_security_witness(text,text) SECURITY DEFINER'],
    ['ALTER TABLE midias ENABLE REPLICA TRIGGER poc_security_barrier',
      'ALTER TABLE midias ENABLE TRIGGER poc_security_barrier'],
    [`CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON membros FOR EACH ROW EXECUTE FUNCTION
      poc_audit_mutation('ativo','regional_id','patente_id','cargo','foto_midia_id','ordem')`,
      `CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON membros FOR EACH ROW EXECUTE FUNCTION
      poc_audit_mutation('ativo','regional_id','patente_id','cargo','foto_midia_id','ordem','titulo','alt_no_uso')`],
    [`CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON agenda FOR EACH ROW EXECUTE FUNCTION
      poc_audit_mutation('ativo','regional_id','_status','capa_midia_id','categoria_id','situacao','periodo','horario','alt_no_uso','destaque')`,
      `CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON agenda FOR EACH ROW EXECUTE FUNCTION
      poc_audit_mutation('ativo','regional_id','_status','capa_midia_id','categoria_id','situacao','periodo','horario','alt_no_uso','destaque',
        'titulo','organizador','descricao','local')`],
    ['ALTER TABLE eventos DROP CONSTRAINT eventos_compromisso_unico; ALTER TABLE eventos ADD CONSTRAINT eventos_compromisso_unico UNIQUE (id)',
      'ALTER TABLE eventos DROP CONSTRAINT eventos_compromisso_unico; ALTER TABLE eventos ADD CONSTRAINT eventos_compromisso_unico UNIQUE (compromisso_id)'],
    ['ALTER TABLE midias_versoes DISABLE TRIGGER poc_versao_imutavel',
      'ALTER TABLE midias_versoes ENABLE TRIGGER poc_versao_imutavel'],
    ['ALTER TABLE midias_objetos ALTER COLUMN versao_fisica DROP NOT NULL',
      'ALTER TABLE midias_objetos ALTER COLUMN versao_fisica SET NOT NULL'],
    ['ALTER TABLE membros DISABLE TRIGGER midias_atribuicao',
      'ALTER TABLE membros ENABLE TRIGGER midias_atribuicao'],
    ['ALTER TABLE filantropia_galeria DISABLE TRIGGER poc_audit', 'ALTER TABLE filantropia_galeria ENABLE TRIGGER poc_audit'],
    ['ALTER TABLE membros ENABLE REPLICA TRIGGER poc_patente',
      'ALTER TABLE membros ENABLE TRIGGER poc_patente'],
    ['ALTER TABLE regionais_representantes DROP CONSTRAINT representantes_mesma_unidade; ALTER TABLE regionais_representantes ADD CONSTRAINT representantes_mesma_unidade FOREIGN KEY (membro_id) REFERENCES membros(id)',
      'ALTER TABLE regionais_representantes DROP CONSTRAINT representantes_mesma_unidade; ALTER TABLE regionais_representantes ADD CONSTRAINT representantes_mesma_unidade FOREIGN KEY (membro_id, _parent_id) REFERENCES membros(id, regional_id)'],
  ]
  for (const [alter, restore] of cases) {
    await query(run, alter)
    try {
      await assert.rejects(startup(source), /estruturas e migrações exigidas/)
      assert.equal(await query(run, 'SELECT count(*) FROM payload_migrations'), String(migrationNames.length))
    } finally {
      await query(run, restore)
    }
  }
  await startup(source)
})

test('prontidão recusa definições organizacionais incompatíveis com os nomes esperados', async () => {
  const run = await postgres(owner, await mkdtemp(join(dir, 'organization-')))
  const index = "CREATE UNIQUE INDEX regionais_sede_nacional ON regionais (tipo) WHERE tipo = 'sede'"
  const fk = 'ALTER TABLE users ADD CONSTRAINT users_unidade_elegivel FOREIGN KEY (regional_id, unidade_elegivel) REFERENCES regionais(id, elegivel)'
  const dropFK = 'ALTER TABLE users DROP CONSTRAINT users_unidade_elegivel;'
  const dropUnique = 'ALTER TABLE regionais DROP CONSTRAINT regionais_elegibilidade;'
  const dropCheck = 'ALTER TABLE users DROP CONSTRAINT users_escopo;'
  const cases = [
    [index.replace('(tipo)', '(id)'), index],
    [index.replace("= 'sede'", "= 'regional'"), index],
    [index.replace('UNIQUE ', ''), index],
  ].map(([change, restore]) =>
    ['DROP INDEX regionais_sede_nacional; ' + change, 'DROP INDEX regionais_sede_nacional; ' + restore])
  cases.push(
    ["ALTER TABLE regionais ALTER COLUMN elegivel SET EXPRESSION AS (tipo <> 'sede')",
      "ALTER TABLE regionais ALTER COLUMN elegivel SET EXPRESSION AS (tipo <> 'subsede_representativa')"],
    ['ALTER TABLE users ALTER COLUMN unidade_elegivel SET EXPRESSION AS (false)',
      'ALTER TABLE users ALTER COLUMN unidade_elegivel SET EXPRESSION AS (true)'],
    [dropFK + ' ALTER TABLE users ADD CONSTRAINT users_unidade_elegivel FOREIGN KEY (regional_id) REFERENCES regionais(id)',
      dropFK + fk],
    [dropFK + dropUnique + ' ALTER TABLE regionais ADD CONSTRAINT regionais_elegibilidade UNIQUE (elegivel, id); ' + fk,
      dropFK + dropUnique + ' ALTER TABLE regionais ADD CONSTRAINT regionais_elegibilidade UNIQUE (id, elegivel); ' + fk],
    [dropCheck + ' ALTER TABLE users ADD CONSTRAINT users_escopo CHECK (true)',
      dropCheck + " ALTER TABLE users ADD CONSTRAINT users_escopo CHECK ((perfil = 'geral' AND regional_id IS NULL) OR (perfil = 'regional' AND regional_id IS NOT NULL))"],
  )

  for (const [alter, restore] of cases) {
    await query(run, alter)
    try {
      await assert.rejects(startup(source), /estruturas e migrações exigidas/, alter)
    } finally {
      await query(run, restore)
    }
    await startup(source)
  }
})

test('provas e testemunhos são vinculados à intenção observada, alvo e transação', async () => {
  const pool = mediaPool(payload)
  const operation = randomUUID()
  const target = 1
  const register = securityProof(['register', operation, randomUUID(), 'dev', 'regionais', target])
  const apply = async (proof: string[], client: Pick<typeof pool, 'query'> = pool) => {
    const { rows: [row] } = await client.query<{ accepted: boolean }>(
      'SELECT public.poc_security_apply($1,$2) AS accepted', proof,
    )
    return row.accepted
  }
  await assert.rejects(apply([register[0], '0'.repeat(64)]), { code: '42501' })
  await assert.rejects(apply([register[0].replace(operation, randomUUID()), register[1]]), { code: '42501' })
  assert.equal(await apply(register), true)
  assert.equal(await apply(register), false)
  const tx = await pool.connect()
  try {
    await tx.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
    const { rows: [{ xid }] } = await tx.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid')
    const getWitness = async (id: string) => {
      const { rows: [row] } = await pool.query<{ witness: string | null }>(
        'SELECT public.poc_security_witness($1,$2) AS witness', securityProof(['witness', id, xid]),
      )
      return row.witness
    }
    assert.equal(await getWitness(operation), null)
    assert.equal(await apply(securityProof(['finish', operation, 'concluida'])), false)
    const observe = securityProof(['observe', operation, randomUUID(), 1, null])
    assert.equal(await apply(observe), true)
    assert.equal(await apply(observe), false)
    assert.equal(await getWitness(randomUUID()), null)
    const witness = await getWitness(operation)
    assert.ok(witness)
    for (const [id, entity, record] of [
      [randomUUID(), 'regionais', target], [operation, 'midias', target], [operation, 'regionais', target + 1],
    ] as const) {
      assert.equal(await apply(securityProof(['arm', id, xid, entity, record, witness]), tx), false)
    }
    const arm = securityProof(['arm', operation, xid, 'regionais', target, witness])
    assert.equal(await apply(arm), false)
    assert.equal(await apply(securityProof(['arm', operation, xid, 'regionais', target, '0'.repeat(64)]), tx), false)
    assert.equal((await tx.query('SELECT id FROM poc_security_effects WHERE id = $1', [operation])).rowCount, 0)
    assert.equal(await apply(arm, tx), true)
    assert.equal(await apply(arm, tx), false)
    await tx.query('ROLLBACK')
    assert.equal(await apply(securityProof(['finish', operation, 'abortada'])), true)
    assert.equal(await getWitness(operation), null)
    assert.equal(await apply(securityProof(['finish', operation, 'concluida'])), false)
  } finally {
    await tx.query('ROLLBACK')
    tx.release()
  }
})

test('a unicidade nacional e a elegibilidade resistem a escritas concorrentes', async () => {
  const pool = mediaPool(payload)
  const create = (slug: string, tipo: string) => pool.query(
    'INSERT INTO regionais (nome, slug, tipo, ativo, pagina_propria) VALUES ($1,$1,$2,false,true) RETURNING id',
    [slug, tipo],
  )
  const nationals = await Promise.allSettled([create('sede-a', 'sede'), create('sede-b', 'sede')])
  assert.equal(nationals.filter(result => result.status === 'fulfilled').length, 1)
  assert.ok(nationals.some(result => result.status === 'rejected' && result.reason.code === '23505'))

  const { rows: [unit] } = await create('atribuicao-concorrente', 'regional')
  const results = await Promise.allSettled([
    pool.query("UPDATE regionais SET tipo = 'subsede_representativa' WHERE id = $1", [unit.id]),
    pool.query("INSERT INTO users (email, perfil, regional_id) VALUES ('corrida@example.invalid','regional',$1)", [unit.id]),
  ])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.ok(results.some(result => result.status === 'rejected' && result.reason.code === '23503'))
})

test('evolução da base 04B mantém IDs, vínculos e metadados desconhecidos', async () => {
  const { runtime, migrator } = await fixture('upgrade')
  await applyLegacy(runtime, migrator, 4)
  const run = await postgres(migrator, await mkdtemp(join(dir, 'upgrade-')))
  await query(run, `
    INSERT INTO regionais (id,nome,tipo,slug) VALUES (31,'Legado fictício','regional','legado-organizacional');
    INSERT INTO users (id,email,perfil,regional_id) VALUES (42,'legado@example.invalid','regional',31);
  `)
  await migrate(runtime, migrator)
  await startup(runtime)
  assert.equal(await query(run, `SELECT
    (u.nome IS NULL AND u.criado_por_id IS NULL AND u.ultimo_acesso_em IS NULL AND r.pagina_propria)
    FROM users u JOIN regionais r ON u.regional_id = r.id WHERE u.id = 42 AND r.id = 31
      AND r.slug = 'legado-organizacional'`), 't')
})

test('desativação de patente concorrente impede nova atribuição e preserva vínculo anterior', async () => {
  const pool = mediaPool(payload)
  const { rows: [unit] } = await pool.query("SELECT id FROM regionais WHERE slug = 'unidade-migrada'")
  const previous = await pool.query("INSERT INTO membros (titulo,regional_id,patente_id,ordem) VALUES ('Existente',$1,5,0) RETURNING id", [unit.id])
  const control = await pool.connect()
  try {
    await control.query('BEGIN')
    await control.query('UPDATE patentes SET ativo = false WHERE id = 5')
    const requested = pool.query("INSERT INTO membros (titulo,regional_id,patente_id,ordem) VALUES ('Concorrente',$1,5,1)", [unit.id])
    const check = assert.rejects(requested, { code: '23514', constraint: 'patente_ativa' })
    await control.query('COMMIT')
    await check
    await pool.query("UPDATE membros SET titulo = 'Edição histórica' WHERE id = $1", [previous.rows[0].id])
    assert.equal((await pool.query('SELECT patente_id FROM membros WHERE id = $1', [previous.rows[0].id])).rows[0].patente_id, 5)
    await pool.query('UPDATE patentes SET ativo = true WHERE id = 5')
  } finally {
    await control.query('ROLLBACK').catch(() => undefined)
    control.release()
  }
})

test('evolução da base 04C.02 reconcilia apenas patentes inequívocas e preserva as referências textuais', async () => {
  const { runtime, migrator } = await fixture('upgrade_pessoas')
  await applyLegacy(runtime, migrator, 7)
  const run = await postgres(migrator, await mkdtemp(join(dir, 'legacy-people-')))
  await query(run, `
    INSERT INTO regionais (id,nome,tipo,slug,pagina_propria,representantes)
      VALUES (51,'Unidade anterior','regional','unidade-anterior',true,'[{"referenciaHistorica":"Nome histórico"}]');
    INSERT INTO membros (id,titulo,regional_id,patente) VALUES
      (61,'Conhecido',51,' Bispa '), (62,'Ambíguo',51,'Diretora - Cardeal'), (63,'Desconhecido',51,NULL);
    INSERT INTO diretoria (id,nome_publico,membro_id) VALUES (71,'Diretoria existente',61);
  `)
  await migrate(runtime, migrator)
  await startup(runtime)
  assert.equal(await query(run, `SELECT count(*) FROM membros m LEFT JOIN patentes p ON p.id = m.patente_id
    WHERE m.regional_id = 51 AND (
      (m.id = 61 AND m.patente_legada = ' Bispa ' AND p.codigo = 'bispa') OR
      (m.id = 62 AND m.patente_legada = 'Diretora - Cardeal' AND m.patente_id IS NULL) OR
      (m.id = 63 AND m.patente_legada IS NULL AND m.patente_id IS NULL)
    )`), '3')
  assert.equal(await query(run, "SELECT referencia_historica FROM regionais_representantes WHERE _parent_id = 51"), 'Nome histórico')
  assert.equal(await query(run, 'SELECT membro_id FROM diretoria WHERE id = 71'), '61')
})

test('migração da 04C.03 recusa vínculos legados duplicados e preserva os registros até revisão', async () => {
  const { runtime, migrator } = await fixture('upgrade_atividades')
  await applyLegacy(runtime, migrator, 9)
  const run = await postgres(migrator, await mkdtemp(join(dir, 'legacy-activities-')))
  await query(run, `
    INSERT INTO regionais (id,nome,tipo,slug,pagina_propria) VALUES (51,'Unidade anterior','regional','atividades-legadas',true);
    INSERT INTO midias (id,uuid,arquivo,tipo,tamanho,operador,regional_id) VALUES
      (57,'foto-legada','foto.jpg','imagem',100,1,51), (58,'video-legado','video.mp4','video',120,1,51);
    INSERT INTO agenda (id,titulo,regional_id,capa_midia_id,_status) VALUES (61,'Agenda anterior',51,57,'published');
    INSERT INTO _agenda_v (id,parent_id,version_titulo,version_regional_id,version_capa_midia_id,version__status)
      VALUES (62,61,'Rascunho anterior',51,57,'draft');
    INSERT INTO eventos (id,titulo,regional_id,capa_midia_id,video_midia_id,compromisso_id) VALUES
      (71,'Evento anterior',51,57,58,61),(72,'Vínculo duplicado',51,57,58,61);
  `)
  await assert.rejects(migrate(runtime, migrator), { code: 1 })
  assert.equal(await query(run, 'SELECT count(*) FROM payload_migrations'), '9')
  assert.equal(await query(run, 'SELECT count(*) FROM eventos WHERE compromisso_id = 61'), '2')
  await query(run, 'UPDATE eventos SET compromisso_id = NULL WHERE id = 72')
  await migrate(runtime, migrator)
  await startup(runtime)
  assert.equal(await query(run, `SELECT EXISTS (
    SELECT FROM agenda a JOIN _agenda_v v ON v.parent_id = a.id JOIN eventos e ON e.compromisso_id = a.id
    WHERE a.id = 61 AND v.id = 62 AND e.id = 71 AND a.capa_midia_id = 57 AND v.version_capa_midia_id = 57
      AND e.video_midia_id = 58 AND a.periodo IS NULL AND v.version_periodo IS NULL AND e.periodo IS NULL
  )`), 't')
  assert.equal(await query(run, 'SELECT count(*) FROM patentes'), '5')
  assert.equal(await query(run, 'SELECT count(*) FROM categorias_atividades WHERE agenda AND eventos'), '9')
  assert.equal(await query(run, 'SELECT count(*) FROM tipos_filantropia'), '12')
})

test('atribuição concorrente bloqueia no catálogo e mantém a categoria histórica', async () => {
  const pool = mediaPool(payload)
  const { rows: [event] } = await pool.query("INSERT INTO eventos (titulo,categoria_id) VALUES ('Histórico',9) RETURNING id")
  const control = await pool.connect()
  try {
    await control.query('BEGIN')
    await control.query('UPDATE categorias_atividades SET eventos = false WHERE id = 9')
    const requested = pool.query("INSERT INTO eventos (titulo,categoria_id) VALUES ('Concorrente',9)")
    const check = assert.rejects(requested, { code: '23514', constraint: 'categoria_aplicavel' })
    await control.query('COMMIT')
    await check
    const { rows: [updated] } = await pool.query("UPDATE eventos SET titulo = 'Histórico revisto' WHERE id = $1 RETURNING categoria_id", [event.id])
    assert.equal(updated.categoria_id, 9)
  } finally {
    await control.query('ROLLBACK')
    await pool.query('UPDATE categorias_atividades SET eventos = true WHERE id = 9')
    control.release()
  }
})

test('migração da 04C.04 preserva mídias prontas e incompletas sem inventar versões', async () => {
  const { runtime, migrator } = await fixture('upgrade_midias')
  await applyLegacy(runtime, migrator, 11)
  const run = await postgres(migrator, await mkdtemp(join(dir, 'midias-legadas-')))
  await query(run, `
    INSERT INTO midias (id,uuid,arquivo,tipo,tamanho,operador,fase,publicado,digest,alt)
    VALUES (61,'c9d88ae8-5f89-4ca9-bd89-01400f105e82','imagem-legada.png','imagem',100,13,'pronta',
      true,repeat('a',64),'Descrição legada'),
      (62,'fede667c-2ba0-46f8-b0a4-07260e504942','incompleta.png','imagem',200,14,'reservada',false,NULL,NULL)
  `)
  const old = await query(run, 'SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM midias m')
  await migrate(runtime, migrator)
  await startup(runtime)
  assert.equal(await query(run,
    "SELECT jsonb_agg(to_jsonb(m)-'versao_atual'-'geracao_divulgacao' ORDER BY id) FROM midias m"), old)
  assert.equal(await query(run, 'SELECT count(*) FROM midias_versoes'), '0')
  assert.equal(await query(run, 'SELECT count(*) FROM midias WHERE versao_atual IS NULL'), '2')
})

test('prontidão exige a definição integral da view de mídia e o EXECUTE restrito', async () => {
  const run = await postgres(owner, await mkdtemp(join(dir, 'view-midias-')))
  const definition = await query(run, "SELECT pg_get_viewdef('public.midias_vigentes'::regclass, false)")
  const view = (body: string, security = true) => `CREATE OR REPLACE VIEW public.midias_vigentes
    WITH (security_invoker=${security}) AS ${body}`
  const changes = [
    definition.replace('v.midia_id = m.id', 'v.midia_id = v.midia_id'),
    definition.replace('(m.otimizado)::text IS DISTINCT FROM', '(m.miniatura)::text IS DISTINCT FROM'),
    definition.replace('m.largura IS DISTINCT FROM', 'm.altura IS DISTINCT FROM'),
  ]
  assert.ok(changes.every(text => text !== definition))
  const confirm = 'FUNCTION public.poc_confirmar_versao_midia(integer,text,bigint,jsonb)'
  for (const [alter, restore] of [
    ...changes.map(body => [view(body), view(definition)]),
    [view(definition, false), view(definition)],
    [`GRANT EXECUTE ON ${confirm} TO PUBLIC`, `REVOKE EXECUTE ON ${confirm} FROM PUBLIC`],
  ]) {
    await query(run, alter)
    try {
      await assert.rejects(startup(source), /estruturas e migrações exigidas/)
    } finally {
      await query(run, restore)
    }
    await startup(source)
  }
})

test('migração 04C.05.02 preserva os vínculos e evidências legadas sem inventar autorizações', async () => {
  const { runtime, migrator } = await fixture('upgrade_usos')
  await applyLegacy(runtime, migrator, 13)
  const run = await postgres(migrator, await mkdtemp(join(dir, 'usos-legados-')))
  await query(run, `
    INSERT INTO midias(id,uuid,arquivo,tipo,tamanho,operador,fase,alt) VALUES
      (61,'c9d88ae8-5f89-4ca9-bd89-01400f105e82','legada.png','imagem',100,13,'pronta','Descrição legada');
    INSERT INTO filantropia(id,titulo) VALUES (61,'Ação legada');
    INSERT INTO filantropia_galeria(_order,_parent_id,id,midia_id,divulgacao_situacao,divulgacao_finalidade,divulgacao_evidencia)
      VALUES(1,61,'item-legado',61,'autorizada','site_institucional','evidencia_historica');
  `)
  await migrate(runtime, migrator)
  await startup(runtime)
  assert.equal(await query(run, "SELECT midia_id FROM midias_utilizacoes WHERE entidade='filantropia' AND registro=61 AND item='item-legado'"), '61')
  assert.equal(await query(run, "SELECT divulgacao_evidencia FROM filantropia_galeria WHERE id='item-legado'"), 'evidencia_historica')
  assert.equal(await query(run, 'SELECT count(*) FROM midias_autorizacoes'), '0')
})

test('prontidão protege o registro de utilização, as evidências e a mutação assinada', async () => {
  const run = await postgres(owner, await mkdtemp(join(dir, 'usos-protegidos-')))
  const database = mediaPool(payload)
  for (const statement of [
    'UPDATE midias_utilizacoes SET revisao=1', 'DELETE FROM midias_revogacoes',
    'SELECT public.poc_autorizar_uso_midia(\'[]\',\'invalida\')',
    'SELECT public.poc_registrar_revogacao_midia(\'[]\',\'invalida\')',
  ]) await assert.rejects(database.query(statement), { code: '42501' }, statement)
  await query(run, 'ALTER TABLE public.eventos_galeria DISABLE TRIGGER midias_sincronizar_uso')
  try {
    await assert.rejects(startup(source), /estruturas e migrações exigidas/)
  } finally {
    await query(run, 'ALTER TABLE public.eventos_galeria ENABLE TRIGGER midias_sincronizar_uso')
  }
  await query(run, 'CREATE POLICY fixture_vazamento ON midias_revogacoes_evidencias USING (true)')
  try {
    await assert.rejects(startup(source), /estruturas e migrações exigidas/)
  } finally {
    await query(run, 'DROP POLICY fixture_vazamento ON midias_revogacoes_evidencias')
  }
  const publicSession = await database.connect()
  try {
    await publicSession.query('BEGIN')
    await publicSession.query('SET LOCAL row_security=off')
    await assert.rejects(publicSession.query('SELECT evidencia FROM midias_autorizacoes'), { code: '42501' })
  } finally {
    await publicSession.query('ROLLBACK')
    publicSession.release()
  }
  await assert.rejects(database.query("SELECT public.poc_exportar_autorizacoes_midia('[]','invalida')"), { code: '42501' })
  await startup(source)
})

test('retomadas exigem prova vinculada e histórico SQL imutável', async () => {
  const run = await postgres(owner, await mkdtemp(join(dir, 'retomadas-protegidas-')))
  const database = mediaPool(payload)
  await assert.rejects(database.query('DELETE FROM midias_retomadas'), { code: '42501' })
  await assert.rejects(database.query("SELECT public.poc_retomar_revogacao_midia('[]','invalida')"), { code: '42501' })
  await query(run, 'ALTER TABLE public.midias_retomadas DISABLE TRIGGER midias_retomada_imutavel')
  try {
    await assert.rejects(startup(source), /estruturas e migrações exigidas/)
  } finally {
    await query(run, 'ALTER TABLE public.midias_retomadas ENABLE TRIGGER midias_retomada_imutavel')
  }
  await startup(source)
})

test('a evolução da 04C.05.02 preserva mídias e bloqueia escritas diretas de identidade e linhagem', async () => {
  const { runtime, migrator } = await fixture('upgrade_objetos')
  await applyLegacy(runtime, migrator, 15)
  const run = await postgres(migrator, await mkdtemp(join(dir, 'objetos-legados-')))
  await query(run, `INSERT INTO midias(id,uuid,arquivo,tipo,tamanho,operador,fase,digest)
    VALUES (61,gen_random_uuid()::text,'foto histórica.png','imagem',100,13,'pronta',repeat('a',64))`)
  const previous = await query(run, 'SELECT to_jsonb(m) FROM midias m WHERE id=61')
  await migrate(runtime, migrator)
  await startup(runtime)
  assert.equal(await query(run, 'SELECT to_jsonb(m) FROM midias m WHERE id=61'), previous)
  assert.equal(await query(run, 'SELECT count(*) FROM midias_objetos'), '0')
  const { pg } = payload.db as unknown as PostgresAdapter
  const restricted = new pg.Client({ connectionString: runtime.href })
  const administrator = new pg.Client({ connectionString: migrator.href })
  await Promise.all([restricted.connect(), administrator.connect()])
  try {
    for (const command of [
      'UPDATE midias_objetos SET versao_fisica=versao_fisica',
      'DELETE FROM midias_objetos_vinculos',
      'TRUNCATE midias_objetos_incidentes',
      'DELETE FROM midias_reaproveitamentos',
      'UPDATE midias_arquivamentos SET arquivada=false',
    ]) await assert.rejects(restricted.query(command), { code: '42501' })
    await assert.rejects(administrator.query("INSERT INTO midias_objetos_vinculos VALUES ('fixture',61,gen_random_uuid())"),
      { code: '23503' })
  } finally {
    await Promise.all([restricted.end(), administrator.end()])
  }
})

test('migração de integridade reconhece somente referências legadas existentes e mantém o histórico', async () => {
  const { runtime, migrator } = await fixture('upgrade_incidentes')
  await applyLegacy(runtime, migrator, 16)
  const run = await postgres(migrator, await mkdtemp(join(dir, 'incidentes-legados-')))
  await query(run, `
    INSERT INTO users(id,email,perfil,ativo) VALUES (81,'exemplo@example.invalid','geral',true);
    INSERT INTO midias(id,uuid,arquivo,tipo,tamanho,operador,fase,mime,digest,origem)
      VALUES (81,'11111111-2222-3333-4444-555555555555','histórica.webp','imagem',12,81,'pronta','image/webp',repeat('a',64),
        'privado/originais/11111111-2222-3333-4444-555555555555');
    INSERT INTO midias_versoes(id,midia_id,sequencia,arquivos,mime,largura,altura,confirmado_por,correlacao,origem_operacao)
      SELECT '11111111-2222-3333-4444-555555555556', m.id,1,jsonb_build_object(
        'origem',jsonb_build_object('chave',m.origem,'sha256',repeat('a',64),'tamanho',12),
        'otimizado',jsonb_build_object('chave','privado/derivados/'||m.uuid||'/1/otimizado','sha256',repeat('b',64),'tamanho',12),
        'miniatura',jsonb_build_object('chave','privado/derivados/'||m.uuid||'/1/miniatura','sha256',repeat('c',64),'tamanho',12)
      ),m.mime,5,5,81,gen_random_uuid(),'reconciliar' FROM midias m WHERE m.id=81;
  `)
  const historic = await query(run, 'SELECT to_jsonb(v) FROM midias_versoes v WHERE midia_id=81')
  await migrate(runtime, migrator)
  await startup(runtime)
  assert.equal(await query(run, 'SELECT to_jsonb(v) FROM midias_versoes v WHERE midia_id=81'), historic)
  assert.equal(await query(run, 'SELECT count(*) FROM midias_objetos_legados WHERE midia_id=81'), '3')
  assert.equal(await query(run, 'SELECT count(*) FROM midias_objetos'), '0')
  const { pg } = payload.db as unknown as PostgresAdapter
  const restricted = new pg.Client({ connectionString: runtime.href })
  await restricted.connect()
  try {
    await assert.rejects(restricted.query("INSERT INTO midias_objetos_legados VALUES (81,'chave posterior')"), { code: '42501' })
    await assert.rejects(restricted.query("SELECT public.poc_confirmar_versao_midia(81,'reconciliar',0,'{}')"), { code: '42501' })
  } finally {
    await restricted.end()
  }
})

test('migração de cotas a partir da 04C.05.04 preserva envios e recusa guarda SQL alterada', async () => {
  const { runtime, migrator } = await fixture('upgrade_cotas')
  await applyLegacy(runtime, migrator, 19)
  const run = await postgres(migrator, await mkdtemp(join(dir, 'cotas-legadas-')))
  await query(run, `
    INSERT INTO users(id,email,perfil,ativo) VALUES (91,'cotas@example.invalid','geral',true);
    INSERT INTO midias(id,uuid,arquivo,tipo,tamanho,operador,fase,expira) VALUES
      (91,gen_random_uuid(),'envio em aberto','imagem',150,91,'recebendo',now()-interval '1 minute'),
      (92,gen_random_uuid(),'reserva vigente','imagem',150,91,'reservada',now()+interval '5 minutes'),
      (93,gen_random_uuid(),'reserva vencida','imagem',150,91,'reservada',now()-interval '1 minute');
  `)
  const history = await query(run, 'SELECT json_agg(midias ORDER BY id) FROM midias')
  await migrate(runtime, migrator)
  await startup(runtime)
  assert.equal(await query(run, 'SELECT json_agg(midias ORDER BY id) FROM midias'), history)
  assert.deepEqual(JSON.parse(await query(run, 'SELECT poc_politica_cotas_json()')), {
    revisao: '1', regime: 'compartilhado', global: 536870912, nacional: null, unidades: [],
  })
  assert.equal(await query(run, 'SELECT string_agg(id::text,\',\' ORDER BY id) FROM midias_cota_exp WHERE reservada'), '91,92')
  assert.equal(await query(run, 'SELECT midia_id FROM midias_envios_cota'), '91')
  await query(run, 'ALTER TABLE public.midias DISABLE TRIGGER midias_guardar_cota')
  try {
    await assert.rejects(startup(runtime), /estruturas e migrações exigidas/)
  } finally {
    await query(run, 'ALTER TABLE public.midias ENABLE TRIGGER midias_guardar_cota')
  }
  await startup(runtime)
})
