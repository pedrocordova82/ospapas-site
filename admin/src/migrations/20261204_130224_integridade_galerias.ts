import { sql, type MigrateDownArgs, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE INDEX midias_utilizacoes_item_galeria ON public.midias_utilizacoes (entidade,item) WHERE contexto='galeria';

    CREATE FUNCTION public.poc_proteger_item_galeria() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      modulo text := replace(TG_TABLE_NAME,'_galeria','');
      escopo integer;
      tipo_midia text;
      versao_poster uuid;
      chave_poster uuid;
      existente boolean;
    BEGIN
      IF TG_OP='UPDATE' AND ROW(NEW.id,NEW._parent_id) IS DISTINCT FROM ROW(OLD.id,OLD._parent_id) THEN
        RAISE EXCEPTION 'Identidade e contexto da galeria são permanentes.' USING ERRCODE='23514';
      END IF;
      IF NEW._order NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'Posição fora dos limites da galeria.' USING ERRCODE='23514';
      END IF;
      IF EXISTS (SELECT FROM public.midias_utilizacoes u WHERE u.entidade=modulo AND u.contexto='galeria'
        AND u.item=NEW.id AND u.registro<>NEW._parent_id) THEN
        RAISE EXCEPTION 'Item pertence a outro contexto.' USING ERRCODE='23514';
      END IF;
      IF modulo='eventos' THEN
        SELECT regional_id INTO escopo FROM public.eventos WHERE id=NEW._parent_id FOR SHARE;
      ELSE
        SELECT regional_id INTO escopo FROM public.filantropia WHERE id=NEW._parent_id FOR SHARE;
      END IF;
      SELECT tipo::text INTO tipo_midia FROM public.midias
        WHERE id=NEW.midia_id AND regional_id IS NOT DISTINCT FROM escopo FOR SHARE;
      IF NOT FOUND OR (NEW.poster_id IS NOT NULL AND tipo_midia<>'video') THEN
        RAISE EXCEPTION 'Mídia incompatível com o contexto da galeria.' USING ERRCODE='23514';
      END IF;
      IF NEW.poster_id IS NOT NULL THEN
        SELECT uuid::uuid,versao_atual INTO chave_poster,versao_poster FROM public.midias
          WHERE id=NEW.poster_id AND regional_id IS NOT DISTINCT FROM escopo AND tipo='imagem' FOR SHARE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Pôster incompatível com o contexto da galeria.' USING ERRCODE='23514';
        END IF;
        SELECT EXISTS (SELECT FROM public.midias_utilizacoes u WHERE u.entidade=modulo AND u.registro=NEW._parent_id
          AND u.contexto='galeria' AND u.item=NEW.id AND u.poster_id=NEW.poster_id AND u.midia_id=NEW.midia_id AND u.ativa)
          INTO existente;
        IF NOT existente AND public.poc_uso_midia_impedido(NULL,chave_poster,versao_poster,NULL,NULL,NULL,NULL,NULL,NULL) THEN
          RAISE EXCEPTION 'Pôster impedido para nova atribuição.' USING ERRCODE='23514';
        END IF;
      END IF;
      RETURN NEW;
    END
    $body$;
    REVOKE ALL ON FUNCTION public.poc_proteger_item_galeria() FROM PUBLIC,ospapas_runtime;
    CREATE TRIGGER midias_item_galeria BEFORE INSERT OR UPDATE ON public.eventos_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_item_galeria();
    CREATE TRIGGER midias_item_galeria BEFORE INSERT OR UPDATE ON public.filantropia_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_item_galeria();
    ALTER TABLE public.eventos_galeria ADD CONSTRAINT eventos_galeria_posicao
      UNIQUE (_parent_id,_order) DEFERRABLE INITIALLY DEFERRED;
    ALTER TABLE public.filantropia_galeria ADD CONSTRAINT filantropia_galeria_posicao
      UNIQUE (_parent_id,_order) DEFERRABLE INITIALLY DEFERRED;
  `)
}

export async function down({ db }: MigrateDownArgs) {
  await db.execute(sql`
    ALTER TABLE public.filantropia_galeria DROP CONSTRAINT filantropia_galeria_posicao;
    ALTER TABLE public.eventos_galeria DROP CONSTRAINT eventos_galeria_posicao;
    DROP TRIGGER midias_item_galeria ON public.filantropia_galeria;
    DROP TRIGGER midias_item_galeria ON public.eventos_galeria;
    DROP FUNCTION public.poc_proteger_item_galeria();
    DROP INDEX public.midias_utilizacoes_item_galeria;
  `)
}
