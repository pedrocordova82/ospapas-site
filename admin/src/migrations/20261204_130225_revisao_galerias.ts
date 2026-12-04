import { sql, type MigrateDownArgs, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    ALTER TABLE public.eventos ADD COLUMN revisao_galeria varchar NOT NULL DEFAULT '1';
    ALTER TABLE public.filantropia ADD COLUMN revisao_galeria varchar NOT NULL DEFAULT '1';

    CREATE FUNCTION public.poc_avancar_revisao_galeria() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      consumidor integer;
    BEGIN
      IF TG_TABLE_NAME IN ('eventos','filantropia') THEN
        NEW.revisao_galeria := CASE WHEN TG_OP='INSERT' THEN '1' ELSE (OLD.revisao_galeria::bigint+1)::text END;
        RETURN NEW;
      END IF;
      consumidor := CASE WHEN TG_OP='DELETE' THEN OLD._parent_id ELSE NEW._parent_id END;
      -- O Payload já avança a revisão ao gravar o consumidor antes de gravar os itens.
      IF TG_TABLE_NAME='eventos_galeria' THEN
        UPDATE public.eventos SET revisao_galeria=revisao_galeria
          WHERE id=consumidor AND xmin<>pg_current_xact_id()::xid;
      ELSE
        UPDATE public.filantropia SET revisao_galeria=revisao_galeria
          WHERE id=consumidor AND xmin<>pg_current_xact_id()::xid;
      END IF;
      RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
    END
    $body$;
    REVOKE ALL ON FUNCTION public.poc_avancar_revisao_galeria() FROM PUBLIC,ospapas_runtime;
    CREATE TRIGGER galeria_revisao BEFORE INSERT OR UPDATE ON public.eventos
      FOR EACH ROW EXECUTE FUNCTION public.poc_avancar_revisao_galeria();
    CREATE TRIGGER galeria_revisao BEFORE INSERT OR UPDATE ON public.filantropia
      FOR EACH ROW EXECUTE FUNCTION public.poc_avancar_revisao_galeria();
    CREATE TRIGGER galeria_revisao BEFORE INSERT OR UPDATE OR DELETE ON public.eventos_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_avancar_revisao_galeria();
    CREATE TRIGGER galeria_revisao BEFORE INSERT OR UPDATE OR DELETE ON public.filantropia_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_avancar_revisao_galeria();
  `)
}

export async function down({ db }: MigrateDownArgs) {
  await db.execute(sql`
    DROP TRIGGER galeria_revisao ON public.filantropia_galeria;
    DROP TRIGGER galeria_revisao ON public.eventos_galeria;
    DROP TRIGGER galeria_revisao ON public.filantropia;
    DROP TRIGGER galeria_revisao ON public.eventos;
    DROP FUNCTION public.poc_avancar_revisao_galeria();
    ALTER TABLE public.filantropia DROP COLUMN revisao_galeria;
    ALTER TABLE public.eventos DROP COLUMN revisao_galeria;
  `)
}
