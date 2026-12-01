import { sql, type MigrateUpArgs, type MigrateDownArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    ALTER TABLE public.midias ADD COLUMN operador_processamento integer REFERENCES public.users(id);
  `)
}

export async function down({ db }: MigrateDownArgs) {
  await db.execute(sql`ALTER TABLE public.midias DROP COLUMN operador_processamento`)
}
