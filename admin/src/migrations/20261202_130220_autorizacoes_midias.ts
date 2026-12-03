import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE VIEW public.midias_vinculos_uso WITH (security_invoker=true) AS
      SELECT 'regionais'::text entidade,id registro,'capa'::text contexto,''::text item,id regional_id,
        capa_midia_id midia_id,NULL::integer poster_id,false contexto_regional,''::text politica FROM public.regionais
      UNION ALL SELECT 'membros',id,'foto','',regional_id,foto_midia_id,NULL,false,'' FROM public.membros
      UNION ALL SELECT 'diretoria',id,'foto','',NULL,capa_midia_id,NULL,false,'' FROM public.diretoria
      UNION ALL SELECT 'agenda',id,'capa','',regional_id,capa_midia_id,NULL,false,'' FROM public.agenda
      UNION ALL SELECT 'eventos',id,'capa','',regional_id,capa_midia_id,NULL,false,'' FROM public.eventos
      UNION ALL SELECT 'eventos',id,'video','',regional_id,video_midia_id,NULL,false,'' FROM public.eventos
      UNION ALL SELECT 'eventos',e.id,'galeria',g.id,e.regional_id,g.midia_id,g.poster_id,false,''
        FROM public.eventos_galeria g JOIN public.eventos e ON e.id=g._parent_id
      UNION ALL SELECT 'filantropia',f.id,'galeria',g.id,f.regional_id,g.midia_id,g.poster_id,
        coalesce(f.responsabilidade_regional,false),
        concat_ws(':',g.divulgacao_situacao::text,g.divulgacao_finalidade::text)
        FROM public.filantropia_galeria g JOIN public.filantropia f ON f.id=g._parent_id;

    CREATE TABLE public.midias_utilizacoes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      entidade text NOT NULL, registro integer NOT NULL, contexto text NOT NULL, item text NOT NULL,
      sede_id integer REFERENCES public.regionais, membro_id integer REFERENCES public.membros,
      diretor_id integer REFERENCES public.diretoria, agenda_id integer REFERENCES public.agenda,
      evento_id integer REFERENCES public.eventos, filantropia_id integer REFERENCES public.filantropia,
      regional_id integer REFERENCES public.regionais, midia_id integer NOT NULL REFERENCES public.midias,
      poster_id integer REFERENCES public.midias, contexto_regional boolean NOT NULL, politica text NOT NULL,
      revisao bigint NOT NULL DEFAULT 1 CHECK (revisao > 0), ativa boolean NOT NULL DEFAULT true,
      criada_em timestamptz NOT NULL DEFAULT clock_timestamp(), vinculada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      UNIQUE (entidade,registro,contexto,item),
      CONSTRAINT midias_uso_consumidor CHECK (
        num_nonnulls(sede_id,membro_id,diretor_id,agenda_id,evento_id,filantropia_id)=1 AND
        entidade IS NOT DISTINCT FROM CASE WHEN sede_id IS NOT NULL THEN 'regionais'
          WHEN membro_id IS NOT NULL THEN 'membros' WHEN diretor_id IS NOT NULL THEN 'diretoria'
          WHEN agenda_id IS NOT NULL THEN 'agenda' WHEN evento_id IS NOT NULL THEN 'eventos' ELSE 'filantropia' END AND
        registro=coalesce(sede_id,membro_id,diretor_id,agenda_id,evento_id,filantropia_id) AND
        ((contexto='galeria' AND item <> '' AND entidade IN ('eventos','filantropia')) OR
         (item='' AND ((contexto='capa' AND entidade IN ('regionais','agenda','eventos')) OR
          (contexto='foto' AND entidade IN ('membros','diretoria')) OR (contexto='video' AND entidade='eventos'))))
      )
    );
    CREATE TABLE public.midias_autorizacoes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), uso_id uuid NOT NULL REFERENCES public.midias_utilizacoes,
      revisao bigint NOT NULL, midia_id integer NOT NULL, versao_id uuid NOT NULL, geracao bigint NOT NULL,
      finalidade text NOT NULL CHECK (finalidade IN ('site_institucional','uso_administrativo')),
      regional_id integer REFERENCES public.regionais, contexto_regional boolean NOT NULL,
      poster_id integer, poster_versao_id uuid, poster_geracao bigint,
      operador integer NOT NULL REFERENCES public.users, verificada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
      evidencia text CHECK (evidencia ~ '^[a-zA-Z0-9_-]{1,120}$'), correlacao uuid NOT NULL UNIQUE,
      FOREIGN KEY (midia_id,versao_id) REFERENCES public.midias_versoes(midia_id,id),
      FOREIGN KEY (poster_id,poster_versao_id) REFERENCES public.midias_versoes(midia_id,id) MATCH FULL,
      CHECK ((poster_id IS NULL)=(poster_geracao IS NULL))
    );
    CREATE INDEX midias_autorizacao_uso ON public.midias_autorizacoes(uso_id,finalidade,verificada_em DESC);
    CREATE TABLE public.midias_revogacoes (
      id uuid PRIMARY KEY, escopo jsonb NOT NULL,
      CONSTRAINT midias_revogacao_escopo CHECK (
        jsonb_typeof(escopo)='object' AND escopo ?& ARRAY['alcance','midia','operador','data','motivo','chaves']
        AND escopo->>'alcance' IN ('ativo','versao','utilizacao') AND jsonb_typeof(escopo->'chaves')='array'
        AND (escopo->>'midia')::uuid IS NOT NULL AND (escopo->>'data')::timestamptz IS NOT NULL
        AND (escopo->>'operador')::integer > 0 AND length(escopo->>'motivo') BETWEEN 1 AND 240
        AND (escopo->>'alcance' <> 'versao' OR (escopo->>'versao')::uuid IS NOT NULL)
        AND (escopo->>'alcance' <> 'utilizacao' OR (escopo->>'uso')::uuid IS NOT NULL
          AND (escopo->>'registro')::integer > 0 AND escopo->>'contexto' IS NOT NULL AND escopo->>'entidade' IS NOT NULL)
      )
    );
    CREATE UNIQUE INDEX midias_revogacao_ativo ON public.midias_revogacoes
      ((escopo->>'midia'),(escopo->>'alcance'),(escopo->>'versao'),(escopo->>'uso')) NULLS NOT DISTINCT;
    CREATE TABLE public.midias_revogacoes_evidencias (
      id uuid PRIMARY KEY REFERENCES public.midias_revogacoes, evidencia text NOT NULL CHECK (evidencia ~ '^[a-zA-Z0-9_-]{1,120}$')
    );
    DO $body$
    BEGIN
      IF to_regclass('public.poc_recovery_midias_revogacoes') IS NOT NULL THEN
        INSERT INTO public.midias_revogacoes SELECT id,escopo-'referenciaEvidencia' FROM public.poc_recovery_midias_revogacoes;
        INSERT INTO public.midias_revogacoes_evidencias SELECT id,escopo->>'referenciaEvidencia'
          FROM public.poc_recovery_midias_revogacoes WHERE escopo ? 'referenciaEvidencia';
      END IF;
    END
    $body$;
    CREATE TRIGGER midias_autorizacao_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_autorizacoes
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_keep_audit();
    CREATE TRIGGER midias_revogacao_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_revogacoes
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_keep_audit();
    CREATE TRIGGER midias_revogacao_evidencia_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_revogacoes_evidencias
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_keep_audit();

    CREATE FUNCTION public.poc_sincronizar_uso_midia(modulo_alvo text, consumidor integer) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF modulo_alvo NOT IN ('regionais','membros','diretoria','agenda','eventos','filantropia') THEN RETURN; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(modulo_alvo || ':' || consumidor, 502052));
      WITH fontes AS MATERIALIZED (
        SELECT f.* FROM public.midias_vinculos_uso f JOIN public.midias m ON m.id=f.midia_id
        LEFT JOIN public.midias p ON p.id=f.poster_id
        WHERE f.entidade=modulo_alvo AND f.registro=consumidor AND m.regional_id IS NOT DISTINCT FROM f.regional_id
          AND (f.poster_id IS NULL OR (p.tipo='imagem' AND p.regional_id IS NOT DISTINCT FROM f.regional_id))
          AND (f.contexto NOT IN ('capa','foto') OR m.tipo='imagem') AND (f.contexto <> 'video' OR m.tipo='video')
      ), desativadas AS (
        UPDATE public.midias_utilizacoes u SET ativa=false,revisao=u.revisao+1
        WHERE u.entidade=modulo_alvo AND u.registro=consumidor AND u.ativa
          AND NOT EXISTS (SELECT FROM fontes f WHERE f.contexto=u.contexto AND f.item=u.item)
        RETURNING u.id,u.regional_id
      ), atualizadas AS (
        INSERT INTO public.midias_utilizacoes AS u (entidade,registro,contexto,item,regional_id,midia_id,poster_id,
          contexto_regional,politica,sede_id,membro_id,diretor_id,agenda_id,evento_id,filantropia_id)
        SELECT f.*, CASE WHEN modulo_alvo='regionais' THEN consumidor END, CASE WHEN modulo_alvo='membros' THEN consumidor END,
          CASE WHEN modulo_alvo='diretoria' THEN consumidor END, CASE WHEN modulo_alvo='agenda' THEN consumidor END,
          CASE WHEN modulo_alvo='eventos' THEN consumidor END, CASE WHEN modulo_alvo='filantropia' THEN consumidor END FROM fontes f
        ON CONFLICT (entidade,registro,contexto,item) DO UPDATE SET ativa=true,revisao=u.revisao+1,
          midia_id=excluded.midia_id,poster_id=excluded.poster_id,regional_id=excluded.regional_id,contexto_regional=excluded.contexto_regional,
          politica=excluded.politica,vinculada_em=CASE WHEN NOT u.ativa OR u.midia_id<>excluded.midia_id
            THEN clock_timestamp() ELSE u.vinculada_em END
        WHERE NOT u.ativa OR ROW(u.midia_id,u.poster_id,u.regional_id,u.contexto_regional,u.politica)
          IS DISTINCT FROM ROW(excluded.midia_id,excluded.poster_id,excluded.regional_id,excluded.contexto_regional,excluded.politica)
        RETURNING u.id,u.regional_id,u.revisao
      )
      INSERT INTO public.poc_audit(operador,ambiente,processo,operacao,entidade,regional,registro,resultado,correlacao)
      SELECT nullif(current_setting('poc.operador',true),'')::integer,
        coalesce(nullif(current_setting('poc.ambiente',true),''),'dev'),'dominio',
        CASE WHEN a.revisao=1 THEN 'criar_utilizacao' ELSE 'invalidar_utilizacao' END,
        CASE WHEN modulo_alvo='filantropia' THEN 'filantropia_galeria' ELSE 'midias_utilizacoes' END,
        a.regional_id,a.id::text,'sucesso',coalesce(nullif(current_setting('poc.correlacao',true),'')::uuid,gen_random_uuid())
      FROM (SELECT * FROM atualizadas UNION ALL SELECT id,regional_id,2 FROM desativadas) a;
    END
    $body$;

    CREATE FUNCTION public.poc_atualizar_uso_midia() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF TG_TABLE_NAME IN ('eventos_galeria','filantropia_galeria') THEN
        IF TG_OP='UPDATE' AND OLD._parent_id IS DISTINCT FROM NEW._parent_id THEN
          PERFORM public.poc_sincronizar_uso_midia(replace(TG_TABLE_NAME,'_galeria',''),OLD._parent_id);
        END IF;
        PERFORM public.poc_sincronizar_uso_midia(replace(TG_TABLE_NAME,'_galeria',''),
          CASE WHEN TG_OP='DELETE' THEN OLD._parent_id ELSE NEW._parent_id END);
      ELSE
        PERFORM public.poc_sincronizar_uso_midia(TG_TABLE_NAME,NEW.id);
      END IF;
      RETURN NULL;
    END
    $body$;

    DO $body$
    DECLARE nome text; f record;
    BEGIN
      FOR f IN SELECT DISTINCT entidade,registro FROM public.midias_vinculos_uso WHERE midia_id IS NOT NULL LOOP
        PERFORM public.poc_sincronizar_uso_midia(f.entidade,f.registro);
      END LOOP;
      FOREACH nome IN ARRAY ARRAY['regionais','membros','diretoria','agenda','eventos','filantropia','eventos_galeria','filantropia_galeria'] LOOP
        EXECUTE format('CREATE CONSTRAINT TRIGGER midias_sincronizar_uso AFTER INSERT OR UPDATE%s ON public.%I
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.poc_atualizar_uso_midia()',
          CASE WHEN nome LIKE '%_galeria' THEN ' OR DELETE' ELSE '' END, nome);
      END LOOP;
    END
    $body$;

    CREATE VIEW public.midias_uso_atual WITH (security_invoker=true) AS
      SELECT u.*,m.uuid::uuid AS midia_uuid,m.geracao_divulgacao AS geracao,m.publicado,m.fase,v.id AS versao,
        p.id AS poster_atual,p.uuid::uuid AS poster_uuid,p.geracao_divulgacao AS poster_geracao, pv.id AS poster_versao
      FROM public.midias_utilizacoes u
      JOIN public.midias_vinculos_uso f USING (entidade,registro,contexto,item)
      JOIN public.midias m ON m.id=u.midia_id AND m.regional_id IS NOT DISTINCT FROM u.regional_id
      LEFT JOIN public.midias_vigentes v ON v.midia_id=m.id
      LEFT JOIN public.midias p ON p.id=coalesce(u.poster_id,v.poster_midia_id) AND p.tipo='imagem'
        AND p.regional_id IS NOT DISTINCT FROM u.regional_id AND p.fase='pronta'
      LEFT JOIN public.midias_vigentes pv ON pv.midia_id=p.id
        AND (u.poster_id IS NOT NULL OR pv.id=v.poster_versao_id)
      WHERE u.ativa AND ROW(u.midia_id,u.poster_id,u.regional_id,u.contexto_regional,u.politica)
        IS NOT DISTINCT FROM ROW(f.midia_id,f.poster_id,f.regional_id,f.contexto_regional,f.politica)
        AND (coalesce(u.poster_id,v.poster_midia_id) IS NULL OR pv.id IS NOT NULL);

    CREATE FUNCTION public.poc_uso_midia_impedido(uso uuid, midia uuid, versao uuid, poster uuid, versao_poster uuid,
      entidade text, registro integer, contexto text, criada timestamptz) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      SELECT EXISTS (
        SELECT FROM public.midias_revogacoes r WHERE
          (r.escopo->>'alcance'='ativo' AND r.escopo->>'midia' IN (midia::text,poster::text)) OR
          (r.escopo->>'alcance'='versao' AND ((r.escopo->>'midia'=midia::text AND r.escopo->>'versao'=versao::text)
            OR (r.escopo->>'midia'=poster::text AND r.escopo->>'versao'=versao_poster::text))) OR
          (r.escopo->>'alcance'='utilizacao' AND (r.escopo->>'uso'=uso::text OR (
            r.escopo->>'midia'=midia::text AND r.escopo->>'entidade'=entidade
            AND (r.escopo->>'registro')::integer=registro AND r.escopo->>'contexto'=contexto
            AND (contexto<>'galeria' OR criada >= (r.escopo->>'data')::timestamptz))))
      )
    $body$;

    CREATE FUNCTION public.poc_estado_uso_midia(uso uuid, finalidade text)
      RETURNS TABLE (estado text, autorizacao uuid) LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path = pg_catalog, pg_temp AS $body$
      SELECT CASE WHEN public.poc_uso_midia_impedido(u.id,u.midia_uuid,u.versao,u.poster_uuid,u.poster_versao,
            u.entidade,u.registro,u.contexto,u.vinculada_em) THEN 'revogada'
          WHEN a.id IS NULL THEN 'pendente'
          WHEN u.fase='pronta' AND ($2='uso_administrativo' OR u.publicado)
            AND ROW(a.revisao,a.versao_id,a.geracao,a.poster_versao_id,a.poster_geracao)
            IS NOT DISTINCT FROM ROW(u.revisao,u.versao,u.geracao,u.poster_versao,u.poster_geracao)
            THEN 'vigente' ELSE 'invalidada' END, a.id
      FROM public.midias_uso_atual u LEFT JOIN LATERAL (
        SELECT * FROM public.midias_autorizacoes a WHERE a.uso_id=$1 AND a.finalidade=$2
        ORDER BY a.verificada_em DESC,a.id LIMIT 1
      ) a ON true WHERE u.id=$1
    $body$;

    CREATE FUNCTION public.poc_autorizar_uso_midia(mensagem text, assinatura text) RETURNS uuid
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      dados jsonb := mensagem::jsonb; conta public.users%ROWTYPE; u public.midias_uso_atual%ROWTYPE;
      finalidade text := dados->>4; evidencia text := dados->>5; novo uuid;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF dados->>0 <> 'autorizar_midia' OR dados->>1 <> pg_current_xact_id()::text
        OR current_setting('transaction_isolation') NOT IN ('read committed','serializable') THEN RETURN NULL; END IF;
      SELECT * INTO conta FROM public.users WHERE id=(dados->>2)::integer AND ativo FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      PERFORM FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      BEGIN LOCK TABLE public.poc_security_intents IN SHARE MODE NOWAIT;
      EXCEPTION WHEN lock_not_available THEN RETURN NULL; END;
      IF EXISTS (SELECT FROM public.poc_security_intents WHERE estado='pendente') THEN RETURN NULL; END IF;
      PERFORM pg_advisory_xact_lock_shared(502052);
      PERFORM FROM public.midias_utilizacoes WHERE id=(dados->>3)::uuid FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT * INTO u FROM public.midias_uso_atual WHERE id=(dados->>3)::uuid;
      IF NOT FOUND THEN RETURN NULL; END IF;
      IF u.regional_id IS NOT NULL THEN
        PERFORM FROM public.regionais WHERE id=u.regional_id AND ativo AND (conta.perfil='geral' OR elegivel) FOR SHARE;
        IF NOT FOUND THEN RETURN NULL; END IF;
      END IF;
      IF conta.perfil <> 'geral' AND (conta.perfil <> 'regional' OR u.regional_id IS NULL
        OR conta.regional_id IS DISTINCT FROM u.regional_id OR u.entidade='filantropia') THEN RETURN NULL; END IF;
      PERFORM FROM public.midias WHERE id IN (u.midia_id,u.poster_atual) ORDER BY id FOR SHARE;
      SELECT * INTO u FROM public.midias_uso_atual WHERE id=(dados->>3)::uuid;
      IF NOT FOUND OR u.versao IS NULL OR u.fase <> 'pronta'
        OR finalidade NOT IN ('site_institucional','uso_administrativo')
        OR (u.entidade='filantropia' AND (finalidade <> 'site_institucional' OR evidencia IS NULL OR u.politica<>'autorizada:site_institucional'))
        OR (finalidade='site_institucional' AND NOT u.publicado)
        OR (finalidade='site_institucional' AND u.poster_atual IS NOT NULL AND
          NOT EXISTS (SELECT FROM public.midias p WHERE p.id=u.poster_atual AND p.publicado AND p.alt ~ '[[:alnum:]]'))
        OR public.poc_uso_midia_impedido(u.id,u.midia_uuid,u.versao,u.poster_uuid,u.poster_versao,
          u.entidade,u.registro,u.contexto,u.vinculada_em)
      THEN RETURN NULL; END IF;
      IF dados->>7='reutilizar' THEN
        SELECT e.autorizacao INTO novo FROM public.poc_estado_uso_midia(u.id,finalidade) e WHERE e.estado='vigente';
        IF novo IS NOT NULL THEN RETURN novo; END IF;
      END IF;
      INSERT INTO public.midias_autorizacoes(uso_id,revisao,midia_id,versao_id,geracao,finalidade,regional_id,
        contexto_regional,poster_id,poster_versao_id,poster_geracao,operador,evidencia,correlacao)
      VALUES(u.id,u.revisao,u.midia_id,u.versao,u.geracao,finalidade,u.regional_id,u.contexto_regional,
        u.poster_atual,u.poster_versao,u.poster_geracao,conta.id,evidencia,(dados->>6)::uuid)
      ON CONFLICT (correlacao) DO NOTHING RETURNING id INTO novo;
      IF novo IS NULL THEN RETURN NULL; END IF;
      INSERT INTO public.poc_audit(operador,ambiente,processo,operacao,entidade,regional,registro,resultado,correlacao)
      VALUES(conta.id,coalesce(nullif(current_setting('poc.ambiente',true),''),'dev'),'dominio','autorizar_utilizacao',
        CASE WHEN u.entidade='filantropia' THEN 'filantropia_galeria' ELSE 'midias_utilizacoes' END,
        u.regional_id,u.id::text,'sucesso',(dados->>6)::uuid);
      RETURN novo;
    END
    $body$;

    CREATE FUNCTION public.poc_registrar_revogacao_midia(mensagem text, assinatura text) RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      dados jsonb := mensagem::jsonb; escopo jsonb := dados->4; operacao uuid := (dados->>3)::uuid;
      alvo public.midias%ROWTYPE; u public.midias_utilizacoes%ROWTYPE; chaves jsonb;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF dados->>0 <> 'revogar_midia' OR dados->>1 <> pg_current_xact_id()::text THEN RETURN false; END IF;
      PERFORM FROM public.users WHERE id=(dados->>2)::integer AND ativo AND perfil='geral' FOR SHARE;
      IF NOT FOUND THEN RETURN false; END IF;
      UPDATE public.poc_recovery_guard SET bloqueado=false WHERE id=1 AND NOT bloqueado;
      IF NOT FOUND THEN RETURN false; END IF;
      PERFORM pg_advisory_xact_lock(502052);
      SELECT * INTO alvo FROM public.midias WHERE uuid=escopo->>'midia' FOR SHARE;
      IF NOT FOUND OR (escopo->>'operador')::integer IS DISTINCT FROM (dados->>2)::integer THEN RETURN false; END IF;
      IF escopo->>'alcance'='utilizacao' THEN
        SELECT * INTO u FROM public.midias_utilizacoes WHERE id=(escopo->>'uso')::uuid AND midia_id=alvo.id FOR SHARE;
        IF NOT FOUND OR ROW(u.entidade,u.registro,u.contexto) IS DISTINCT FROM
          ROW(escopo->>'entidade',(escopo->>'registro')::integer,escopo->>'contexto') THEN RETURN false; END IF;
      ELSIF escopo->>'alcance'='versao' AND NOT EXISTS (
        SELECT FROM public.midias_versoes v WHERE v.midia_id=alvo.id AND v.id=(escopo->>'versao')::uuid
      ) THEN RETURN false;
      END IF;
      SELECT coalesce(jsonb_agg(DISTINCT 'midias/' || (f.prova->>'sha256') ||
        CASE WHEN f.tipo='otimizado' AND alvo.tipo='video' THEN '.mp4' ELSE '.webp' END),'[]'::jsonb) INTO chaves
      FROM public.midias_versoes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f(tipo,prova)
      WHERE v.midia_id=alvo.id AND f.tipo IN ('otimizado','poster')
        AND (escopo->>'alcance'<>'versao' OR v.id=(escopo->>'versao')::uuid);
      UPDATE public.poc_security_effects SET aplicado=true
        WHERE id=nullif(current_setting('poc.security_id',true),'')::uuid AND entidade='midias'
          AND registro=alvo.id AND xid=pg_current_xact_id() AND NOT aplicado;
      IF NOT FOUND THEN RETURN false; END IF;
      escopo := escopo || jsonb_build_object('chaves',chaves,'data',clock_timestamp());
      INSERT INTO public.midias_revogacoes VALUES(operacao,escopo) ON CONFLICT DO NOTHING;
      IF NOT FOUND THEN RAISE EXCEPTION 'Revogação já registrada.' USING ERRCODE='23505'; END IF;
      IF dados->>5 IS NOT NULL THEN INSERT INTO public.midias_revogacoes_evidencias VALUES(operacao,dados->>5); END IF;
      INSERT INTO public.poc_audit(operador,ambiente,processo,operacao,entidade,regional,registro,resultado,correlacao)
      VALUES((dados->>2)::integer,coalesce(nullif(current_setting('poc.ambiente',true),''),'dev'),'dominio',
        'revogar_' || (escopo->>'alcance'),CASE WHEN escopo->>'entidade'='filantropia' THEN 'filantropia_galeria'
          ELSE 'midias_revogacoes' END,alvo.regional_id,operacao::text,'bloqueio_registrado',operacao);
      RETURN true;
    END
    $body$;

    CREATE FUNCTION public.poc_revogacao_para_diario(mensagem text, assinatura text) RETURNS jsonb
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE dados jsonb := mensagem::jsonb; resultado jsonb;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF dados->>0 <> 'diario_midia' THEN RETURN NULL; END IF;
      SELECT r.escopo || jsonb_strip_nulls(jsonb_build_object('referenciaEvidencia',e.evidencia))
      INTO resultado FROM public.midias_revogacoes r LEFT JOIN public.midias_revogacoes_evidencias e USING (id)
      WHERE r.id=(dados->>1)::uuid;
      RETURN resultado;
    END
    $body$;

    CREATE FUNCTION public.poc_exportar_autorizacoes_midia(mensagem text, assinatura text) RETURNS jsonb
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE dados jsonb := mensagem::jsonb;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF dados->>0 <> 'backup_midia' OR dados->>1 <> pg_current_xact_id()::text THEN RETURN NULL; END IF;
      RETURN jsonb_build_object(
        'autorizacoes',(SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.id),'[]') FROM public.midias_autorizacoes a),
        'evidencias',(SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.id),'[]') FROM public.midias_revogacoes_evidencias e)
      );
    END
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_lock_backup() RETURNS void
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      LOCK TABLE public.users,public.users_sessions,public.regionais,public.membros,public.agenda,public._agenda_v,
        public.eventos,public.diretoria,public.midias,public.publicacoes,public.poc_audit,public.poc_security_intents,
        public.poc_security_effects,public.patentes,public.regionais_representantes,public.categorias_atividades,
        public.tipos_filantropia,public.filantropia,public.filantropia_tipos_acao,public.eventos_galeria,
        public.filantropia_galeria,public.midias_utilizacoes,public.midias_autorizacoes,public.midias_revogacoes,
        public.midias_revogacoes_evidencias IN SHARE MODE NOWAIT;
    $body$;

    REVOKE ALL ON public.midias_utilizacoes,public.midias_autorizacoes,public.midias_revogacoes,
      public.midias_revogacoes_evidencias,public.midias_uso_atual,public.midias_vinculos_uso FROM PUBLIC,ospapas_runtime;
    ALTER TABLE public.midias_autorizacoes ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.midias_revogacoes_evidencias ENABLE ROW LEVEL SECURITY;
    GRANT SELECT ON public.midias_utilizacoes,public.midias_uso_atual,public.midias_vinculos_uso,public.midias_revogacoes,
      public.midias_autorizacoes,public.midias_revogacoes_evidencias TO ospapas_runtime;
    REVOKE ALL ON FUNCTION public.poc_sincronizar_uso_midia(text,integer),public.poc_atualizar_uso_midia(),
      public.poc_uso_midia_impedido(uuid,uuid,uuid,uuid,uuid,text,integer,text,timestamptz),
      public.poc_estado_uso_midia(uuid,text),public.poc_autorizar_uso_midia(text,text),
      public.poc_registrar_revogacao_midia(text,text),public.poc_revogacao_para_diario(text,text),
      public.poc_exportar_autorizacoes_midia(text,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.poc_sincronizar_uso_midia(text,integer),
      public.poc_uso_midia_impedido(uuid,uuid,uuid,uuid,uuid,text,integer,text,timestamptz),
      public.poc_estado_uso_midia(uuid,text),public.poc_autorizar_uso_midia(text,text),
      public.poc_registrar_revogacao_midia(text,text),public.poc_revogacao_para_diario(text,text),
      public.poc_exportar_autorizacoes_midia(text,text) TO ospapas_runtime;
  `)
}

export async function down() {
  throw new Error('A reversão removeria o histórico de autorização e revogação. Use a recuperação aprovada.')
}
