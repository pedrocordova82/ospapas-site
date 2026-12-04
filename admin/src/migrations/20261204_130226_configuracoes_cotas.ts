import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE TABLE public.midias_politica_cotas (
      id integer PRIMARY KEY CHECK (id=1),
      revisao bigint NOT NULL DEFAULT 1 CHECK (revisao>0),
      global integer NOT NULL CHECK (global BETWEEN 0 AND 536870912),
      nacional integer CHECK (nacional BETWEEN 0 AND 268435456 AND nacional<=global)
    );
    INSERT INTO public.midias_politica_cotas (id,global) VALUES (1,536870912);
    CREATE TABLE public.midias_cotas_unidades (
      unidade integer PRIMARY KEY REFERENCES public.regionais(id),
      bytes integer NOT NULL CHECK (bytes BETWEEN 0 AND 268435456)
    );
    CREATE TABLE public.midias_envios_cota (
      midia_id integer PRIMARY KEY REFERENCES public.midias(id),
      tentativa uuid NOT NULL UNIQUE,
      registrada_em timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    INSERT INTO public.midias_envios_cota (midia_id,tentativa)
      SELECT m.id,gen_random_uuid() FROM public.midias m
      WHERE m.digest IS NULL AND m.origem IS NULL AND (m.fase='recebendo' OR EXISTS (
        SELECT FROM public.poc_audit a WHERE a.entidade='midias' AND a.registro=m.id::text
          AND a.operacao='reconciliar_tentativa' AND a.resultado='pendente'
      )) AND NOT EXISTS (SELECT FROM public.midias_objetos_vinculos v WHERE v.chave_logica='privado/originais/' || m.uuid);
    REVOKE ALL ON public.midias_politica_cotas,public.midias_cotas_unidades,public.midias_envios_cota FROM PUBLIC,ospapas_runtime;
    GRANT SELECT ON public.midias_politica_cotas,public.midias_cotas_unidades,public.midias_envios_cota TO ospapas_runtime;

    CREATE OR REPLACE VIEW public.midias_cota_exp WITH (security_invoker = true) AS
      SELECT m.id,m.regional_id,m.tamanho,
        NOT prova.usada AND (e.midia_id IS NOT NULL OR
          (m.fase IN ('reservada','recebendo') AND coalesce(m.expira>clock_timestamp(),false))) AS reservada,
        prova.usada AS utilizada,
        e.midia_id IS NOT NULL AND NOT prova.usada AS inconclusa,
        m.tamanho<=0 OR trunc(m.tamanho)<>m.tamanho AS inconsistente
      FROM public.midias m LEFT JOIN public.midias_envios_cota e ON e.midia_id=m.id
      CROSS JOIN LATERAL (SELECT m.digest IS NOT NULL OR m.origem IS NOT NULL OR EXISTS (
        SELECT FROM public.midias_objetos_vinculos v WHERE v.chave_logica='privado/originais/' || m.uuid
      ) AS usada) prova;

    CREATE FUNCTION public.poc_cobrar_cota_midia(escopo integer, bytes numeric) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      politica public.midias_politica_cotas%ROWTYPE;
      teto integer;
      total numeric;
      local numeric;
      inconsistente boolean;
    BEGIN
      PERFORM pg_advisory_xact_lock(502011);
      -- A mudança de tupla impede leitura antiga em transação com snapshot fixo.
      UPDATE public.midias_politica_cotas SET revisao=revisao WHERE id=1 RETURNING * INTO politica;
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

    CREATE FUNCTION public.poc_guardar_cota_midia() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      anterior boolean := false;
      prova boolean := false;
      compromisso boolean := false;
      agora timestamptz := clock_timestamp();
    BEGIN
      IF TG_OP='UPDATE' THEN
        IF ROW(NEW.uuid,NEW.regional_id,NEW.tamanho,NEW.operador) IS DISTINCT FROM
           ROW(OLD.uuid,OLD.regional_id,OLD.tamanho,OLD.operador) THEN
          RAISE EXCEPTION 'Identidade do compromisso de mídia é permanente.' USING ERRCODE='23514';
        END IF;
        prova := EXISTS (SELECT FROM public.midias_objetos_vinculos v WHERE v.chave_logica='privado/originais/' || OLD.uuid);
        compromisso := EXISTS (SELECT FROM public.midias_envios_cota e WHERE e.midia_id=OLD.id);
        anterior := OLD.digest IS NOT NULL OR OLD.origem IS NOT NULL OR prova OR compromisso
          OR (OLD.fase IN ('reservada','recebendo') AND coalesce(OLD.expira>agora,false));
        IF NEW.fase='pendente' AND (OLD.fase='recebendo' OR (compromisso AND OLD.digest IS NULL))
          AND (OLD.fase<>'recebendo' OR NOT coalesce(OLD.expira>agora,false) OR NOT prova) THEN
          RAISE EXCEPTION 'O envio expirou ou a identidade do original está pendente.' USING ERRCODE='P0409';
        END IF;
        IF (OLD.digest IS NOT NULL OR OLD.origem IS NOT NULL) AND NOT prova
          AND NEW.digest IS NULL AND NEW.origem IS NULL THEN
          RAISE EXCEPTION 'Original registrado exige reconciliação.' USING ERRCODE='P0409';
        END IF;
      END IF;
      IF NOT anterior AND (NEW.digest IS NOT NULL OR NEW.origem IS NOT NULL OR
        (NEW.fase IN ('reservada','recebendo') AND coalesce(NEW.expira>agora,false))) THEN
        PERFORM public.poc_cobrar_cota_midia(NEW.regional_id,NEW.tamanho);
      END IF;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER midias_guardar_cota BEFORE INSERT OR UPDATE OF uuid,regional_id,tamanho,operador,digest,origem,fase,expira
      ON public.midias FOR EACH ROW EXECUTE FUNCTION public.poc_guardar_cota_midia();

    CREATE FUNCTION public.poc_guardar_cota_vinculo() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      ativo public.midias%ROWTYPE;
    BEGIN
      SELECT * INTO ativo FROM public.midias WHERE id=NEW.midia_id;
      IF NEW.chave_logica='privado/originais/' || ativo.uuid AND NOT EXISTS (
        SELECT FROM public.midias_cota_exp c WHERE c.id=ativo.id AND (c.utilizada OR c.reservada)
      ) THEN PERFORM public.poc_cobrar_cota_midia(ativo.regional_id,ativo.tamanho); END IF;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER midias_cota_vinculo BEFORE INSERT ON public.midias_objetos_vinculos
      FOR EACH ROW EXECUTE FUNCTION public.poc_guardar_cota_vinculo();

    CREATE FUNCTION public.poc_politica_cotas_json() RETURNS jsonb
      LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $body$
      SELECT jsonb_build_object('revisao',p.revisao::text,
        'regime',CASE WHEN p.nacional IS NULL THEN 'compartilhado' ELSE 'distribuido' END,
        'global',p.global,'nacional',p.nacional,
        'unidades',coalesce((SELECT jsonb_agg(to_jsonb(u) ORDER BY unidade) FROM public.midias_cotas_unidades u),'[]'::jsonb))
      FROM public.midias_politica_cotas p WHERE p.id=1
    $body$;

    CREATE FUNCTION public.poc_alterar_cotas(mensagem text, assinatura text) RETURNS jsonb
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
      PERFORM pg_advisory_xact_lock(502011);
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

    CREATE FUNCTION public.poc_estado_envio_cota(mensagem text, assinatura text) RETURNS boolean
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
        PERFORM pg_advisory_xact_lock(502011);
        SELECT * INTO midia FROM public.midias WHERE id=(dados->>3)::integer AND operador=conta
          AND fase='recebendo' AND expira>clock_timestamp() FOR UPDATE;
        IF NOT FOUND THEN RETURN false; END IF;
        INSERT INTO public.midias_envios_cota (midia_id,tentativa) VALUES (midia.id,(dados->>4)::uuid)
          ON CONFLICT DO NOTHING;
        RETURN FOUND;
      END IF;
      IF dados->>5 IS DISTINCT FROM 'encerrar' THEN RETURN false; END IF;
      PERFORM pg_advisory_xact_lock(502011);
      PERFORM FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado FOR SHARE;
      IF NOT FOUND THEN RETURN false; END IF;
      DELETE FROM public.midias_envios_cota WHERE midia_id=(dados->>3)::integer AND tentativa=(dados->>4)::uuid;
      RETURN FOUND;
    END
    $body$;

    REVOKE ALL ON FUNCTION public.poc_cobrar_cota_midia(integer,numeric),public.poc_guardar_cota_midia(),
      public.poc_guardar_cota_vinculo(),public.poc_politica_cotas_json(),public.poc_alterar_cotas(text,text),
      public.poc_estado_envio_cota(text,text) FROM PUBLIC,ospapas_runtime;
    GRANT EXECUTE ON FUNCTION public.poc_politica_cotas_json(),public.poc_alterar_cotas(text,text),
      public.poc_estado_envio_cota(text,text) TO ospapas_runtime;

    DO $body$
    DECLARE
      original text := pg_get_functiondef('public.poc_reaproveitar_midia(text,text)'::regprocedure);
      ajustada text;
    BEGIN
      ajustada := replace(original, '
        OR (SELECT coalesce(sum(tamanho),0) FROM public.midias_cota_exp WHERE reservada OR utilizada) + m.tamanho > 536870912
        OR (SELECT coalesce(sum(tamanho),0) FROM public.midias_cota_exp WHERE regional_id IS NULL
          AND (reservada OR utilizada)) + m.tamanho > 268435456', '');
      IF ajustada=original THEN RAISE EXCEPTION 'Definição anterior de reaproveitamento incompatível.'; END IF;
      EXECUTE ajustada;
    END
    $body$;
  `)
}

export async function down() {
  throw new Error('A reversão exige preservar a distribuição e os compromissos de envio por recuperação verificada.')
}
