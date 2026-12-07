import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE FUNCTION public.poc_serializar_cota_midia() RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      PERFORM pg_advisory_xact_lock(502011);
      -- Invalida snapshots anteriores sem alterar a revisão pública.
      UPDATE public.midias_politica_cotas SET revisao=revisao WHERE id=1;
      IF NOT FOUND THEN RAISE EXCEPTION 'Política de cotas indisponível.' USING ERRCODE='P0409'; END IF;
    END
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_cobrar_cota_midia(escopo integer, bytes numeric) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      politica public.midias_politica_cotas%ROWTYPE;
      teto integer;
      total numeric;
      local numeric;
      inconsistente boolean;
    BEGIN
      -- Os gatilhos chamam esta função após serializar a transição.
      SELECT * INTO politica FROM public.midias_politica_cotas WHERE id=1;
      IF NOT FOUND THEN RAISE EXCEPTION 'Política de cotas indisponível.' USING ERRCODE='P0409'; END IF;
      teto := CASE WHEN politica.nacional IS NULL THEN 268435456
        WHEN escopo IS NULL THEN politica.nacional
        ELSE coalesce((SELECT u.bytes FROM public.midias_cotas_unidades u WHERE u.unidade=escopo),0) END;
      SELECT coalesce(sum(c.tamanho),0),coalesce(sum(c.tamanho) FILTER (WHERE c.regional_id IS NOT DISTINCT FROM escopo),0),
        coalesce(bool_or(c.inconsistente),false) INTO total,local,inconsistente
      FROM public.midias_cota_exp c WHERE c.utilizada OR c.reservada;
      IF inconsistente OR bytes<=0 OR trunc(bytes)<>bytes OR total+bytes>politica.global OR local+bytes>teto THEN
        RAISE EXCEPTION 'Cota de originais e reservas excedida ou indisponível.' USING ERRCODE='P0409';
      END IF;
    END
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_guardar_cota_midia() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      anterior boolean := false;
      prova boolean := false;
      compromisso boolean := false;
      original boolean := NEW.digest IS NOT NULL OR NEW.origem IS NOT NULL;
      temporaria boolean := NEW.fase IN ('reservada','recebendo');
      agora timestamptz;
    BEGIN
      IF TG_OP='UPDATE' THEN
        IF ROW(NEW.uuid,NEW.regional_id,NEW.tamanho,NEW.operador) IS DISTINCT FROM
           ROW(OLD.uuid,OLD.regional_id,OLD.tamanho,OLD.operador) THEN
          RAISE EXCEPTION 'Identidade do compromisso de mídia é permanente.' USING ERRCODE='23514';
        END IF;
        -- O processamento de um original já contabilizado não disputa a capacidade.
        IF OLD.fase NOT IN ('reservada','recebendo') AND NOT temporaria
          AND original AND (OLD.digest IS NOT NULL OR OLD.origem IS NOT NULL) THEN RETURN NEW; END IF;
      ELSE
        IF NOT original AND NOT temporaria THEN RETURN NEW; END IF;
        PERFORM FROM public.users WHERE id=NEW.operador FOR KEY SHARE;
        IF NEW.regional_id IS NOT NULL THEN
          PERFORM FROM public.regionais WHERE id=NEW.regional_id FOR KEY SHARE;
        END IF;
      END IF;
      PERFORM public.poc_serializar_cota_midia();
      agora := clock_timestamp();
      IF TG_OP='UPDATE' THEN
        prova := EXISTS (SELECT FROM public.midias_objetos_vinculos v WHERE v.chave_logica='privado/originais/' || OLD.uuid);
        compromisso := EXISTS (SELECT FROM public.midias_envios_cota e WHERE e.midia_id=OLD.id);
        anterior := OLD.digest IS NOT NULL OR OLD.origem IS NOT NULL OR prova OR compromisso
          OR (OLD.fase IN ('reservada','recebendo') AND coalesce(OLD.expira>agora,false));
        IF OLD.fase='reservada' AND NEW.fase='recebendo' AND NOT coalesce(OLD.expira>agora,false) THEN
          RAISE EXCEPTION 'A reserva expirou antes do envio.' USING ERRCODE='P0409';
        END IF;
        IF ((NEW.fase='pendente' AND (OLD.fase='recebendo' OR (compromisso AND OLD.digest IS NULL)))
          OR (original AND OLD.digest IS NULL AND OLD.origem IS NULL AND OLD.fase IN ('reservada','recebendo')))
          AND (OLD.fase<>'recebendo' OR NOT coalesce(OLD.expira>agora,false) OR NOT prova) THEN
          RAISE EXCEPTION 'O envio expirou ou a identidade do original está pendente.' USING ERRCODE='P0409';
        END IF;
        IF (OLD.digest IS NOT NULL OR OLD.origem IS NOT NULL) AND NOT prova AND NOT original THEN
          RAISE EXCEPTION 'Original registrado exige reconciliação.' USING ERRCODE='P0409';
        END IF;
      END IF;
      IF NOT anterior AND (original OR (temporaria AND coalesce(NEW.expira>agora,false))) THEN
        PERFORM public.poc_cobrar_cota_midia(NEW.regional_id,NEW.tamanho);
      END IF;
      RETURN NEW;
    END
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_guardar_cota_vinculo() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      ativo public.midias%ROWTYPE;
    BEGIN
      SELECT * INTO ativo FROM public.midias WHERE id=NEW.midia_id;
      IF NEW.chave_logica IS DISTINCT FROM 'privado/originais/' || ativo.uuid THEN RETURN NEW; END IF;
      SELECT * INTO ativo FROM public.midias WHERE id=NEW.midia_id FOR SHARE;
      PERFORM public.poc_serializar_cota_midia();
      IF ativo.fase='recebendo' AND NOT coalesce(ativo.expira>clock_timestamp(),false) THEN
        RAISE EXCEPTION 'O envio expirou antes do vínculo do original.' USING ERRCODE='P0409';
      END IF;
      IF NOT EXISTS (SELECT FROM public.midias_cota_exp c WHERE c.id=ativo.id AND (c.utilizada OR c.reservada)) THEN
        PERFORM public.poc_cobrar_cota_midia(ativo.regional_id,ativo.tamanho);
      END IF;
      RETURN NEW;
    END
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_alterar_cotas(mensagem text, assinatura text) RETURNS jsonb
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      dados jsonb := mensagem::jsonb;
      conta integer := (dados->>2)::integer;
      proposta jsonb := dados->5;
      teto_global integer := (proposta->>'global')::integer;
      teto_nacional integer := (proposta->>'nacional')::integer;
      anterior jsonb;
      posterior jsonb;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF dados->>0 IS DISTINCT FROM 'cota_politica' OR dados->>1 IS DISTINCT FROM pg_current_xact_id()::text
        OR NOT public.poc_fronteira_objeto_midia() THEN RETURN NULL; END IF;
      PERFORM FROM public.users WHERE id=conta AND ativo AND perfil='geral' FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      -- A política escreve alocações com FK. Trave suas unidades antes da capacidade.
      IF jsonb_typeof(proposta->'unidades')='array' THEN
        PERFORM FROM public.regionais r WHERE r.id IN (
          SELECT unidade FROM jsonb_to_recordset(proposta->'unidades') AS u(unidade integer,bytes integer)
        ) ORDER BY r.id FOR KEY SHARE;
      END IF;
      PERFORM public.poc_serializar_cota_midia();
      anterior := public.poc_politica_cotas_json();
      IF anterior IS NULL OR anterior->>'revisao' IS DISTINCT FROM dados->>4 THEN
        RAISE EXCEPTION 'A política de cotas mudou. Consulte a revisão atual.' USING ERRCODE='P0409';
      END IF;
      IF teto_global IS NULL OR teto_global NOT BETWEEN 0 AND 536870912
        OR teto_nacional IS NULL OR teto_nacional NOT BETWEEN 0 AND 268435456
        OR jsonb_typeof(proposta->'unidades') IS DISTINCT FROM 'array' OR EXISTS (
          SELECT FROM jsonb_to_recordset(proposta->'unidades') AS u(unidade integer,bytes integer)
          LEFT JOIN public.regionais r ON r.id=u.unidade WHERE r.id IS NULL OR u.bytes IS NULL OR u.bytes NOT BETWEEN 0 AND 268435456
        ) OR EXISTS (
          SELECT FROM jsonb_to_recordset(proposta->'unidades') AS u(unidade integer,bytes integer)
          GROUP BY unidade HAVING count(*)>1
        ) OR teto_nacional+(SELECT coalesce(sum(bytes),0)
          FROM jsonb_to_recordset(proposta->'unidades') AS u(unidade integer,bytes integer))>teto_global THEN
        RAISE EXCEPTION 'Distribuição de cotas inválida.' USING ERRCODE='P0409';
      END IF;
      IF EXISTS (
        SELECT FROM public.midias_cota_exp c
        LEFT JOIN jsonb_to_recordset(proposta->'unidades') AS u(unidade integer,bytes integer) ON u.unidade=c.regional_id
        WHERE c.utilizada OR c.reservada
        GROUP BY c.regional_id,u.bytes HAVING bool_or(c.inconsistente)
          OR sum(c.tamanho)>CASE WHEN c.regional_id IS NULL THEN teto_nacional ELSE coalesce(u.bytes,0) END
      ) THEN RAISE EXCEPTION 'A distribuição deve acomodar os bytes utilizados e reservados.' USING ERRCODE='P0409'; END IF;
      IF dados->>6='true' THEN RETURN jsonb_build_object('valida',true,'revisao',anterior->>'revisao'); END IF;
      IF dados->>6 IS DISTINCT FROM 'false' THEN RETURN NULL; END IF;
      UPDATE public.midias_politica_cotas SET global=teto_global,nacional=teto_nacional,revisao=revisao+1 WHERE id=1;
      DELETE FROM public.midias_cotas_unidades;
      INSERT INTO public.midias_cotas_unidades (unidade,bytes)
        SELECT unidade,bytes FROM jsonb_to_recordset(proposta->'unidades') AS u(unidade integer,bytes integer);
      posterior := public.poc_politica_cotas_json();
      INSERT INTO public.poc_audit (operador,processo,ambiente,operacao,entidade,registro,resultado,anterior,novo,correlacao)
        VALUES (conta,'configuracoes',dados->>3,'alterar_cotas','configuracoes','cotas','sucesso',
          anterior || '{"perfil":"geral"}'::jsonb,posterior || '{"perfil":"geral"}'::jsonb,(dados->>7)::uuid);
      RETURN posterior;
    END
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_estado_envio_cota(mensagem text, assinatura text) RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      dados jsonb := mensagem::jsonb;
      conta integer := (dados->>2)::integer;
      midia public.midias%ROWTYPE;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF dados->>0 IS DISTINCT FROM 'cota_envio' OR dados->>1 IS DISTINCT FROM pg_current_xact_id()::text
        THEN RETURN false; END IF;
      IF dados->>5='iniciar' THEN
        IF NOT public.poc_fronteira_objeto_midia() THEN RETURN false; END IF;
        PERFORM FROM public.users u WHERE u.id=conta AND u.ativo FOR SHARE;
        IF NOT FOUND THEN RETURN false; END IF;
      ELSIF dados->>5='encerrar' THEN
        PERFORM FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado FOR SHARE;
        IF NOT FOUND THEN RETURN false; END IF;
      ELSE RETURN false;
      END IF;
      SELECT * INTO midia FROM public.midias WHERE id=(dados->>3)::integer FOR UPDATE;
      IF NOT FOUND THEN RETURN false; END IF;
      PERFORM public.poc_serializar_cota_midia();
      IF dados->>5='iniciar' THEN
        IF midia.operador IS DISTINCT FROM conta OR midia.fase<>'recebendo'
          OR NOT coalesce(midia.expira>clock_timestamp(),false) THEN RETURN false; END IF;
        INSERT INTO public.midias_envios_cota (midia_id,tentativa) VALUES (midia.id,(dados->>4)::uuid)
          ON CONFLICT DO NOTHING;
      ELSE
        DELETE FROM public.midias_envios_cota WHERE midia_id=midia.id AND tentativa=(dados->>4)::uuid;
      END IF;
      RETURN FOUND;
    END
    $body$;

    REVOKE ALL ON FUNCTION public.poc_serializar_cota_midia() FROM PUBLIC,ospapas_runtime;

    DO $body$
    DECLARE
      original text := pg_get_functiondef('public.poc_reaproveitar_midia(text,text)'::regprocedure);
      ajustada text;
    BEGIN
      -- A inserção do novo ativo trava a capacidade depois das verificações da origem.
      ajustada := replace(original, '      PERFORM pg_advisory_xact_lock(502011);
', '');
      IF ajustada=original THEN RAISE EXCEPTION 'Definição anterior de reaproveitamento incompatível.'; END IF;
      EXECUTE ajustada;
    END
    $body$;
  `)
}

export async function down() {
  throw new Error('A reversão exige recuperação verificada dos compromissos e da política de cotas.')
}
