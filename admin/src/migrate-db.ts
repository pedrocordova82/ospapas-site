import { getPayload, type Migration } from 'payload'
import { adminConfig, disposableDatabaseURL, requireExperimentalEnvironment } from './config.ts'
import { appliedMigrations } from './database-readiness.ts'
import { mediaPool } from './media/model.ts'
import { migrations } from './migrations/index.ts'
import { requireDirectConnection } from './security/database.ts'
import { coordinationKey } from './security/database-proof.ts'

async function migrateDatabase() {
  requireExperimentalEnvironment()
  const config = adminConfig()
  requireDirectConnection()
  const database = disposableDatabaseURL(process.env.DATABASE_MIGRATION_URL)
  const runtime = config.database
  if (database.hostname !== runtime.hostname || database.port !== runtime.port ||
      database.pathname !== runtime.pathname || database.username === runtime.username) {
    throw new Error('Use a identidade de migração separada no mesmo banco descartável.')
  }
  const key = coordinationKey()
  let opened = false
  const { createConfig } = await import('./payload.config.ts')
  const payload = await getPayload({
    config: createConfig({ ...config, database }, () => {
      if (opened) throw new Error('Conexão da migração perdida. Execute o comando novamente.')
      opened = true
    }),
    disableOnInit: true,
    key: 'migration',
  })
  try {
    const pool = mediaPool(payload)
    await pool.query('SET search_path TO public, pg_catalog')
    const applied = await appliedMigrations(pool)
    if (!applied.length) {
      const { rows: [state] } = await pool.query<{ empty: boolean }>(`
        SELECT NOT EXISTS (
          SELECT FROM pg_catalog.pg_class WHERE relnamespace = 'public'::regnamespace
          UNION ALL
          SELECT FROM pg_catalog.pg_type WHERE typnamespace = 'public'::regnamespace
          UNION ALL
          SELECT FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::regnamespace
          UNION ALL
          SELECT FROM pg_catalog.pg_namespace WHERE nspname = 'ospapas_private'
        ) AS empty
      `)
      if (!state?.empty) throw new Error('Banco com objetos sem histórico versionado. Migração recusada.')
    }

    await payload.db.migrate({ migrations: migrations as unknown as Migration[] })
    await pool.query('INSERT INTO ospapas_private.coordination_key (id, key) VALUES (1, $1) ON CONFLICT DO NOTHING', [key])
    const { rows: [secret] } = await pool.query<{ valid: boolean }>(
      'SELECT key = $1 AS valid FROM ospapas_private.coordination_key WHERE id = 1', [key],
    )
    if (!secret?.valid) throw new Error('Chave de coordenação incompatível com a base.')
    console.info('Migrações conferidas.')
  } finally {
    key.fill(0)
    try {
      await payload.destroy()
    } finally {
      await mediaPool(payload).end()
    }
  }
}

try {
  await migrateDatabase()
} catch (error) {
  if (error instanceof Error && /^(Recursos experimentais|Configure |Use |Banco com objetos|Histórico|Chave de coordenação)/.test(error.message)) {
    console.error(error.message)
  } else {
    console.error('Migração recusada ou interrompida. Confira o destino, o papel e o histórico.')
  }
  process.exitCode = 1
}
