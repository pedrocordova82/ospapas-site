import { randomUUID } from 'node:crypto'
import { migrationNames } from './migrations/manifest.ts'
import { securityProof } from './security/database-proof.ts'
import { assertOperational, type DatabaseClient } from './security/database.ts'

export async function appliedMigrations(client: DatabaseClient) {
  const { rows: [table] } = await client.query<{ exists: boolean }>(
    "SELECT to_regclass('public.payload_migrations') IS NOT NULL AS exists",
  )
  if (!table?.exists) return []
  const { rows } = await client.query<{ name: string; batch: string | null }>(
    'SELECT name, batch::text FROM public.payload_migrations ORDER BY id',
  )
  if (rows.some(({ name, batch }, index) => name !== migrationNames[index] || !/^[1-9][0-9]*$/.test(batch ?? ''))) {
    throw new Error('Histórico de migrações incompatível.')
  }
  return rows.map(row => row.name)
}

export async function assertDatabaseReady(client: DatabaseClient) {
  try {
    const applied = await appliedMigrations(client)
    if (applied.length !== migrationNames.length) throw new Error()

    const { rows: [structure] } = await client.query<{ valid: boolean }>(`
      SELECT NOT EXISTS (
        SELECT FROM unnest(ARRAY['users_sessions', 'users', 'regionais', 'membros', 'agenda', '_agenda_v',
          'eventos', 'diretoria', 'midias', 'publicacoes', 'payload_kv', 'payload_locked_documents',
          'payload_locked_documents_rels', 'payload_preferences', 'payload_preferences_rels', 'poc_audit',
          'poc_recovery_guard', 'poc_security_intents', 'poc_security_effects']) AS name
        WHERE to_regclass('public.' || name) IS NULL
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('users', 'poc_security_barrier'), ('regionais', 'poc_security_barrier'),
          ('membros', 'poc_security_barrier'), ('midias', 'poc_security_barrier'),
          ('users', 'poc_security_no_removal'), ('regionais', 'poc_security_no_removal'),
          ('membros', 'poc_security_no_removal'), ('midias', 'poc_security_no_removal'),
          ('users', 'poc_audit'), ('regionais', 'poc_audit'), ('membros', 'poc_audit'), ('midias', 'poc_audit'),
          ('agenda', 'poc_audit'), ('eventos', 'poc_audit'), ('diretoria', 'poc_audit'), ('publicacoes', 'poc_audit'),
          ('poc_audit', 'poc_keep_audit')
        ) AS expected(table_name, trigger_name)
        WHERE NOT EXISTS (
          SELECT FROM pg_catalog.pg_trigger
          WHERE tgrelid = to_regclass('public.' || expected.table_name)
            AND tgname = expected.trigger_name AND tgenabled IN ('O', 'A')
        )
      ) AND to_regclass('public.poc_security_pending') IS NOT NULL
        AND to_regprocedure('public.poc_security_lock_intent(uuid,text)') IS NOT NULL
        AND to_regprocedure('public.poc_lock_backup()') IS NOT NULL AS valid
    `)
    if (!structure?.valid) throw new Error()
  } catch {
    throw new Error('Banco sem as estruturas e migrações exigidas pelo runtime.')
  }

  await assertOperational(client)
  const { rows: [role] } = await client.query<{ restricted: boolean }>(`
    SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
      AND pg_has_role(current_user, 'ospapas_runtime', 'USAGE')
      AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
      AND NOT has_database_privilege(current_user, current_database(), 'TEMP')
      AND NOT has_schema_privilege(current_user, 'ospapas_private', 'USAGE')
      AND NOT has_parameter_privilege(current_user, 'session_replication_role', 'SET')
      AND NOT has_table_privilege(current_user, 'public.poc_audit', 'UPDATE, DELETE, TRUNCATE, TRIGGER')
      AND NOT EXISTS (
        SELECT FROM unnest(ARRAY['poc_security_intents', 'poc_security_effects', 'poc_recovery_guard', 'payload_migrations']) AS name
        WHERE has_table_privilege(current_user, 'public.' || name, 'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER')
      )
      AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_class
        WHERE relnamespace = 'public'::regnamespace AND pg_has_role(current_user, relowner, 'MEMBER')
      ) AS restricted
      FROM pg_catalog.pg_roles WHERE rolname = current_user
  `)
  if (!role?.restricted) throw new Error('Use o papel de runtime com privilégios restritos.')
  try {
    await client.query('SELECT public.poc_security_apply($1, $2)', securityProof(['init', randomUUID()]))
  } catch {
    throw new Error('Chave de coordenação ausente ou incompatível.')
  }
}
