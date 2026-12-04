import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  adminConfig, disposableDatabaseURL, localStorageEndpoint, publicationNamespace,
} from '../src/config.ts'

const env = {
  ADMIN_ENV: 'dev',
  NODE_ENV: 'production' as const,
  DATABASE_URL: 'postgresql://fixture:senha-ficticia@127.0.0.1:5432/ospapas_poc_config',
  PAYLOAD_SECRET: 'segredo-sintetico-usado-apenas-nos-testes',
}
const root = new URL('../', import.meta.url)

test('build de produção local continua DEV', () => {
  const config = adminConfig(env)
  assert.equal(config.environment, 'dev')
  assert.equal(config.database.pathname, '/ospapas_poc_config')
  assert.equal(publicationNamespace(env), 'dev')
})

test('ambiente deve ser explícito e namespaces simulados só divergem em DEV', () => {
  for (const ADMIN_ENV of [undefined, 'production', 'DEV', 'dev ']) {
    assert.throws(() => adminConfig({ ...env, ADMIN_ENV }), /ADMIN_ENV/)
  }
  assert.equal(publicationNamespace({ ...env, POC_PUBLIC_ENV: 'hml' }), 'hml')
  assert.throws(() => adminConfig({ ...env, ADMIN_ENV: 'prd', POC_PUBLIC_ENV: 'dev' }), /incompatível/)
  assert.throws(() => adminConfig({ ...env, POC_PUBLIC_ENV: 'inválido' }), /inválido/)
})

test('segredos ausentes ou curtos e endereços inválidos geram erros sanitizados', () => {
  for (const PAYLOAD_SECRET of [undefined, 'curto', ' '.repeat(32)]) {
    assert.throws(() => adminConfig({ ...env, PAYLOAD_SECRET }), /PAYLOAD_SECRET/)
  }
  for (const DATABASE_URL of [undefined, 'url-com-segredo-ficticio', 'https://example.invalid/fixture']) {
    assert.throws(() => adminConfig({ ...env, DATABASE_URL }), {
      message: 'Configure uma DATABASE_URL PostgreSQL válida, com banco explícito.',
    })
  }
  assert.throws(() => localStorageEndpoint('endereco-com-segredo-ficticio'), {
    message: 'Configure um endpoint S3 local válido para o emulador.',
  })
})

test('destino descartável exige loopback, nome reservado e parâmetros inequívocos', () => {
  assert.equal(disposableDatabaseURL(env.DATABASE_URL).port, '5432')
  for (const url of [
    env.DATABASE_URL.replace('127.0.0.1', 'db.example.invalid'),
    env.DATABASE_URL.replace('ospapas_poc_config', 'postgres'),
    env.DATABASE_URL + '?host=db.example.invalid',
    env.DATABASE_URL + '?dbname=postgres',
    env.DATABASE_URL + '?options=-csearch_path=outro',
    env.DATABASE_URL.replace(':senha-ficticia', ''),
  ]) {
    assert.throws(() => disposableDatabaseURL(url), /PostgreSQL/)
    assert.throws(() => adminConfig({ ...env, DATABASE_URL: url }), /PostgreSQL/)
  }
  assert.throws(() => localStorageEndpoint('https://s3.example.invalid'), /emulador/)
})

test('flag herdada não autoriza preparação pelo backend em nenhum ambiente', () => {
  for (const ADMIN_ENV of ['dev', 'hml', 'prd']) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/payload.config.ts')"], {
      cwd: root, env: { ...env, ADMIN_ENV, POC_PREPARE_SCHEMA: '1' }, encoding: 'utf8',
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Use npm run db:prepare/)
    assert.doesNotMatch(result.stderr, /senha-ficticia|segredo-sintetico/)
  }
})

test('preparação, emuladores e demonstração recusam HML e PRD antes de acessar destinos', () => {
  for (const ADMIN_ENV of ['hml', 'prd']) {
    for (const entry of ['src/prepare-db.ts', 'scripts/prepare-storage.ts', 'scripts/prepare-publication.ts',
      'scripts/publication-demo.ts', 'scripts/recovery.ts']) {
      const result = spawnSync(process.execPath, [entry, 'backup'], {
        cwd: root, env: { ...env, NODE_ENV: 'development', ADMIN_ENV }, encoding: 'utf8',
      })
      assert.equal(result.status, 1, entry)
      assert.match(result.stderr, /somente em ADMIN_ENV=dev/, entry)
    }
  }
})


test('HML e PRD aceitam o nome do banco definitivo e recusam flags experimentais', () => {
  const DATABASE_URL = 'postgresql://fixture:senha-ficticia@db.example.invalid/administrativo?sslmode=require'
  for (const ADMIN_ENV of ['hml', 'prd']) {
    assert.equal(adminConfig({ ...env, ADMIN_ENV, DATABASE_URL }).database.pathname, '/administrativo')
    assert.throws(() => adminConfig({ ...env, ADMIN_ENV, DATABASE_URL, POC_PREPARE_SCHEMA: '1' }), /db:prepare/)
    assert.throws(() => adminConfig({ ...env, ADMIN_ENV, DATABASE_URL, PAYLOAD_DROP_DATABASE: 'true' }), /desativada/)
  }
})

test('o wrapper carrega .env.poc somente com uma declaração explícita de DEV', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ospapas-env-teste-'))
  try {
    for (const folder of ['scripts', 'src', 'node_modules/next/dist/bin']) {
      mkdirSync(join(dir, folder), { recursive: true })
    }
    cpSync(new URL('scripts/next.mjs', root), join(dir, 'scripts/next.mjs'))
    cpSync(new URL('src/config.ts', root), join(dir, 'src/config.ts'))
    writeFileSync(join(dir, 'node_modules/next/dist/bin/next'),
      'console.log(JSON.stringify([process.env.ADMIN_ENV, process.env.FIXTURE_MARKER ?? null, process.env.DATABASE_MIGRATION_URL ?? null]))')

    const run = (file: string, ADMIN_ENV?: string) => {
      writeFileSync(join(dir, '.env.poc'), file)
      return spawnSync(process.execPath, ['scripts/next.mjs', 'build'], {
        cwd: dir, env: { ...env, ADMIN_ENV }, encoding: 'utf8',
      })
    }

    const local = run('ADMIN_ENV=dev\nFIXTURE_MARKER=carregado\nDATABASE_MIGRATION_URL=valor-ficticio\n')
    assert.equal(local.status, 0, local.stderr)
    assert.deepEqual(JSON.parse(local.stdout), ['dev', 'carregado', null])
    for (const value of ['hml', 'prd']) {
      const file = `ADMIN_ENV=${value}\nFIXTURE_MARKER=carregado\n`
      for (const inherited of [undefined, 'dev']) {
        const result = run(file, inherited)
        assert.equal(result.status, 1)
        assert.match(result.stderr, /\.env\.poc deve declarar ADMIN_ENV=dev/)
        assert.equal(result.stdout, '')
      }
      const protectedRuntime = run('ADMIN_ENV=dev\nFIXTURE_MARKER=carregado\n', value)
      assert.equal(protectedRuntime.status, 0, protectedRuntime.stderr)
      assert.deepEqual(JSON.parse(protectedRuntime.stdout), [value, null, null])
    }
    for (const file of ['FIXTURE_MARKER=carregado\n', 'ADMIN_ENV=prd\nexport ADMIN_ENV=dev\n']) {
      const ambiguous = run(file)
      assert.equal(ambiguous.status, 1)
      assert.match(ambiguous.stderr, /uma única vez/)
    }
    const empty = run('ADMIN_ENV=dev\n', '')
    assert.equal(empty.status, 1)
    assert.match(empty.stderr, /Configure ADMIN_ENV explicitamente/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('erros SQL com referências privadas de Filantropia são identificados antes do log', async () => {
  const { privateActivityError } = await import('../src/domain/activity-errors.ts')
  const privateError = { query: 'INSERT INTO "filantropia_galeria" ("divulgacao_evidencia") VALUES ($1)', params: ['referencia_privada'] }
  assert.equal(privateActivityError(privateError), true)
  assert.equal(privateActivityError({ cause: { table: 'filantropia' } }), true)
  assert.equal(privateActivityError({ query: 'SELECT id FROM eventos' }), false)
})

test('indicador de cota respeita limiares, zero e medição desconhecida', async () => {
  const { capacityIndicator } = await import('../src/media/quotas.ts')
  const usage = { regional: null, utilizados: 0, reservados: 0, inconclusos: 0, inconsistente: false, cota: 1000 }
  for (const [usados, estado] of [[700,'normal'],[701,'preventivo'],[849,'preventivo'],[850,'alerta'],
    [949,'alerta'],[950,'critico'],[999,'critico'],[1000,'limite_atingido'],[1001,'limite_atingido']] as const) {
    assert.equal(capacityIndicator({ ...usage, reservados: usados }).estado, estado)
  }
  const empty = capacityIndicator({ ...usage, cota: 0 })
  assert.equal(empty.percentual, null)
  assert.equal(empty.disponivel, 0)
  assert.equal(empty.estado, 'limite_atingido')
  const unknown = capacityIndicator({ ...usage, inconsistente: true })
  assert.equal(unknown.disponivel, null)
  assert.equal(unknown.medicao, 'desconhecida')
  assert.equal(capacityIndicator({ ...usage, reservados: 100, inconclusos: 100 }).disponivel, 900)
})
