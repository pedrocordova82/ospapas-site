import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    ALTER TYPE public.enum_regionais_tipo ADD VALUE 'subsede';
    ALTER TYPE public.enum_regionais_tipo ADD VALUE 'subsede_representativa';
  `)
}

export async function down() {
  throw new Error('A reversão de tipos exige restauração isolada do backup anterior.')
}
