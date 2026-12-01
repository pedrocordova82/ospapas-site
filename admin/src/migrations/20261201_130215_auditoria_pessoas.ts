import { sql, type MigrateDownArgs, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.membros
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation(
        'ativo','regional_id','patente_id','cargo','foto_midia_id','ordem','titulo','alt_no_uso');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.diretoria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation(
        'ativo','membro_id','capa_midia_id','cargo','patente_id','regional_id','reaproveitado_de_id','ordem',
        'nome_publico','alt_no_uso');
  `)
}

export async function down({ db }: MigrateDownArgs) {
  await db.execute(sql`
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.membros
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation(
        'ativo','regional_id','patente_id','cargo','foto_midia_id','ordem');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.diretoria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation(
        'ativo','membro_id','capa_midia_id','cargo','patente_id','regional_id','reaproveitado_de_id','ordem');
  `)
}
