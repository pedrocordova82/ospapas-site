import { sql, type MigrateDownArgs, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.agenda
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','_status','capa_midia_id',
        'categoria_id','situacao','periodo','horario','alt_no_uso','destaque','titulo','organizador','descricao','local');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.eventos
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','compromisso_id','capa_midia_id',
        'video_midia_id','categoria_id','periodo','alt_no_uso','destaque','titulo','descricao','local','cidade','estado');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.filantropia
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','periodo','apresentacao',
        'impacto','quantidade_beneficiarios','publico_atendido_instituicao','confirmacao_verificador_id',
        'confirmacao_verificado_em','destaque','titulo','descricao','cidade','estado','instituicao','responsabilidade_regional');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE OR DELETE ON public.eventos_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_ref_atividade('_order','midia_id','poster_id','alt_no_uso','id');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE OR DELETE ON public.filantropia_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_ref_atividade('_order','midia_id','poster_id','alt_no_uso',
        'divulgacao_situacao','divulgacao_finalidade','divulgacao_verificador_id','divulgacao_verificado_em','id');
  `)
}

export async function down({ db }: MigrateDownArgs) {
  await db.execute(sql`
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.agenda
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','_status','capa_midia_id',
        'categoria_id','situacao','periodo','horario','alt_no_uso','destaque');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.eventos
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','compromisso_id','capa_midia_id',
        'video_midia_id','categoria_id','periodo','alt_no_uso','destaque');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.filantropia
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','periodo','apresentacao',
        'impacto','quantidade_beneficiarios','publico_atendido_instituicao','confirmacao_verificador_id','confirmacao_verificado_em','destaque');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE OR DELETE ON public.eventos_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_ref_atividade('_order','midia_id','poster_id','alt_no_uso');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE OR DELETE ON public.filantropia_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_ref_atividade('_order','midia_id','poster_id','alt_no_uso',
        'divulgacao_situacao','divulgacao_finalidade','divulgacao_verificador_id','divulgacao_verificado_em');
  `)
}
