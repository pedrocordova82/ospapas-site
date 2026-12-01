import { postgresAdapter } from '@payloadcms/db-postgres'
import { APIError, buildConfig } from 'payload'
import { adminConfig } from './config.ts'
import { assertDisposableDatabaseIdentity, disposableDatabaseIdentityQuery } from './experimental.ts'
import { organizationConflict } from './access/organization.ts'
import { collections } from './access/collections.ts'

import { publicacoes } from './publication/queue.ts'
import { midias } from './media/collection.ts'
import { mediaPool } from './media/model.ts'
import { auditDenial, databaseConflict, protectCollection, readAudit } from './security/controls.ts'
import { assertDatabaseReady } from './database-readiness.ts'
import { bindSecurityTransactions } from './security/coordination.ts'

export function createConfig(
  { database, environment, secret }: ReturnType<typeof adminConfig>,
  migrationLock?: () => void,
) {
  return buildConfig({
    admin: { user: 'users' },
    collections: [...collections, midias, publicacoes].map(protectCollection),
    endpoints: [readAudit],
    hooks: {
      afterError: [async ({ error, req }) => {
        const conflict = organizationConflict(error)
        if (conflict) return { status: 409, response: { errors: [{ message: conflict }] } }
        if (databaseConflict(error)) {
          return { status: 409, response: { errors: [{ message: 'Conflito concorrente. Consulte o estado atual.' }] } }
        }
        if (error instanceof APIError) {
          await auditDenial(req, error.status).catch(() => req.payload.logger.warn('Falha ao registrar recusa de acesso.'))
        }
      }],
    },
    onInit: async payload => {
      await assertDatabaseReady(mediaPool(payload))
      bindSecurityTransactions(payload)
    },
    db: postgresAdapter({
      pool: {
        connectionString: database.href,
        max: migrationLock ? 1 : 3,
        idleTimeoutMillis: migrationLock ? 0 : undefined,
        connectionTimeoutMillis: 5_000,
        // O pool verifica cada conexão DEV antes de entregá-la ao adaptador.
        onConnect: environment === 'dev' ? async client => {
          const { rows: [row] } = await client.query<{ identity: string }>(disposableDatabaseIdentityQuery)
          assertDisposableDatabaseIdentity(database, row?.identity)
          if (migrationLock) {
            migrationLock()
            await client.query('SELECT pg_advisory_lock(40402, 61042)')
          }
        } : undefined,
      },
      transactionOptions: { isolationLevel: 'serializable' },
      push: false,
      disableCreateDatabase: true,
    }),
    graphQL: { disable: true },
    secret,
    typescript: { autoGenerate: false },
  })
}

export default createConfig(adminConfig())
