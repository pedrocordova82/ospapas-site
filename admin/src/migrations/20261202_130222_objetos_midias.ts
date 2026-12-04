import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE TABLE public.midias_objetos (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      regional_id integer REFERENCES public.regionais(id),
      ambiente text NOT NULL CHECK (ambiente IN ('dev','hml')),
      destino text NOT NULL,
      bucket text NOT NULL,
      chave text NOT NULL,
      versao_fisica text NOT NULL CHECK (versao_fisica NOT IN ('','null')),
      sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      tamanho integer NOT NULL CHECK (tamanho > 0 AND tamanho <= 209715200),
      mime text NOT NULL,
      receita text NOT NULL,
      origem integer NOT NULL REFERENCES public.midias(id),
      confirmada_em timestamptz NOT NULL DEFAULT statement_timestamp(),
      UNIQUE (ambiente,destino,bucket,chave,versao_fisica)
    );
    CREATE INDEX midias_objetos_dedup ON public.midias_objetos
      (ambiente,destino,bucket,regional_id,receita,sha256,tamanho,mime);
    CREATE TABLE public.midias_objetos_vinculos (
      chave_logica text PRIMARY KEY,
      midia_id integer NOT NULL REFERENCES public.midias(id),
      objeto_id uuid NOT NULL REFERENCES public.midias_objetos(id)
    );
    CREATE INDEX midias_objetos_vinculos_objeto ON public.midias_objetos_vinculos (objeto_id);
    CREATE TABLE public.midias_objetos_incidentes (
      objeto_id uuid PRIMARY KEY REFERENCES public.midias_objetos(id),
      detectado_em timestamptz NOT NULL DEFAULT statement_timestamp()
    );
    CREATE TABLE public.midias_arquivamentos (
      midia_id integer PRIMARY KEY REFERENCES public.midias(id),
      arquivada boolean NOT NULL,
      responsavel integer NOT NULL REFERENCES public.users(id),
      registrada_em timestamptz NOT NULL DEFAULT statement_timestamp()
    );
    CREATE TABLE public.midias_reaproveitamentos (
      nacional_id integer PRIMARY KEY REFERENCES public.midias(id),
      regional_id integer NOT NULL,
      versao_regional uuid NOT NULL,
      membro_id integer NOT NULL REFERENCES public.membros(id),
      versao_nacional uuid NOT NULL,
      responsavel integer NOT NULL REFERENCES public.users(id),
      contexto text NOT NULL CHECK (contexto='diretoria'),
      registrada_em timestamptz NOT NULL DEFAULT statement_timestamp(),
      correlacao uuid NOT NULL UNIQUE,
      FOREIGN KEY (regional_id,versao_regional) REFERENCES public.midias_versoes(midia_id,id),
      FOREIGN KEY (nacional_id,versao_nacional) REFERENCES public.midias_versoes(midia_id,id)
    );
    CREATE INDEX midias_reaproveitamentos_origem ON public.midias_reaproveitamentos (regional_id,versao_regional);

    CREATE TRIGGER midias_objeto_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_objetos
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_versao_midia_imutavel();
    CREATE TRIGGER midias_objeto_vinculo_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_objetos_vinculos
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_versao_midia_imutavel();
    CREATE TRIGGER midias_objeto_incidente_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_objetos_incidentes
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_versao_midia_imutavel();
    CREATE TRIGGER midias_reaproveitamento_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_reaproveitamentos
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_versao_midia_imutavel();

    CREATE FUNCTION public.poc_validar_objetos_da_versao() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF EXISTS (SELECT FROM jsonb_each(NEW.arquivos) f
        JOIN public.midias_objetos_vinculos v ON v.chave_logica=f.value->>'chave'
        JOIN public.midias_objetos o ON o.id=v.objeto_id
        WHERE v.midia_id<>NEW.midia_id OR o.sha256<>f.value->>'sha256'
          OR o.tamanho<>(f.value->>'tamanho')::integer
          OR EXISTS (SELECT FROM public.midias_objetos_incidentes i WHERE i.objeto_id=o.id))
        THEN RAISE EXCEPTION 'Prova incompatível com a identidade física protegida.' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER midias_versao_objetos BEFORE INSERT ON public.midias_versoes
      FOR EACH ROW EXECUTE FUNCTION public.poc_validar_objetos_da_versao();

    CREATE FUNCTION public.poc_fronteira_objeto_midia() RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN false; END IF;
      PERFORM FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado FOR SHARE;
      IF NOT FOUND THEN RETURN false; END IF;
      BEGIN LOCK TABLE public.poc_security_intents IN SHARE MODE NOWAIT;
      EXCEPTION WHEN lock_not_available THEN RETURN false; END;
      RETURN NOT EXISTS (SELECT FROM public.poc_security_intents WHERE estado='pendente');
    END
    $body$;

    CREATE FUNCTION public.poc_vincular_objeto_midia(mensagem text, assinatura text) RETURNS uuid
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      d jsonb := mensagem::jsonb;
      m public.midias%ROWTYPE;
      o public.midias_objetos%ROWTYPE;
      alvo integer := (d->>2)::integer;
      conta public.users%ROWTYPE;
      chave_logica text := d->>3;
      operacao text := d->>13;
      dedup uuid := (d->>12)::uuid;
      existente uuid;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF d->>0 IS DISTINCT FROM 'objeto_midia' OR d->>1 IS DISTINCT FROM pg_current_xact_id()::text
        OR NOT public.poc_fronteira_objeto_midia() THEN RETURN NULL; END IF;
      SELECT * INTO m FROM public.midias WHERE id=alvo;
      SELECT * INTO conta FROM public.users WHERE id=(d->>14)::integer AND ativo FOR SHARE;
      IF NOT FOUND OR (conta.perfil <> 'geral' AND (conta.perfil <> 'regional' OR m.regional_id IS NULL
        OR conta.regional_id IS DISTINCT FROM m.regional_id)) THEN RETURN NULL; END IF;
      IF m.regional_id IS NOT NULL THEN
        PERFORM FROM public.regionais WHERE id=m.regional_id AND ativo AND (conta.perfil='geral' OR elegivel) FOR SHARE;
        IF NOT FOUND THEN RETURN NULL; END IF;
      END IF;
      SELECT * INTO m FROM public.midias WHERE id=alvo FOR SHARE;
      IF NOT FOUND OR (CASE operacao
        WHEN 'envio' THEN m.fase<>'recebendo' OR m.expira <= clock_timestamp() OR m.operador<>conta.id
          OR chave_logica <> 'privado/originais/' || m.uuid OR m.tamanho<>(d->>10)::integer
        WHEN 'processar' THEN m.fase<>'processando' OR m.expira <= clock_timestamp()
          OR m.operador_processamento IS DISTINCT FROM conta.id
          OR chave_logica NOT IN ('privado/derivados/' || m.uuid || '/' || m.tentativa || '/otimizado',
             'privado/derivados/' || m.uuid || '/' || m.tentativa || '/miniatura',
             'privado/derivados/' || m.uuid || '/' || m.tentativa || '/poster')
        WHEN 'reconciliar' THEN conta.perfil<>'geral' OR m.fase<>'pronta' OR dedup IS NOT NULL
          OR NOT EXISTS (SELECT FROM public.midias_vigentes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f
            WHERE v.midia_id=m.id AND f.value->>'chave'=chave_logica
            AND f.value->>'sha256'=d->>9 AND (f.value->>'tamanho')::integer=(d->>10)::integer)
        ELSE true END) THEN RETURN NULL; END IF;
      SELECT v.objeto_id INTO existente FROM public.midias_objetos_vinculos v WHERE v.chave_logica=d->>3;
      IF FOUND THEN RETURN NULL; END IF;
      IF dedup IS NOT NULL THEN
        SELECT * INTO o FROM public.midias_objetos p WHERE p.id=dedup AND p.regional_id IS NOT DISTINCT FROM m.regional_id
          AND p.chave=d->>15 AND ROW(p.ambiente,p.destino,p.bucket,p.versao_fisica,p.sha256,p.tamanho,p.mime,p.receita)
          = ROW(d->>4,d->>5,d->>6,d->>8,d->>9,(d->>10)::integer,d->>11,d->>7)
          AND NOT EXISTS (SELECT FROM public.midias_objetos_incidentes i WHERE i.objeto_id=p.id);
        IF NOT FOUND THEN RETURN NULL; END IF;
      ELSE
        IF NOT (CASE WHEN operacao='reconciliar' THEN d->>15=d->>3
          ELSE starts_with(d->>15,(d->>3) || '/') AND substring(d->>15,length(d->>3)+2) ~ '^[0-9a-f-]{36}$' END)
          THEN RETURN NULL; END IF;
        INSERT INTO public.midias_objetos (regional_id,ambiente,destino,bucket,chave,versao_fisica,sha256,tamanho,mime,receita,origem)
          VALUES (m.regional_id,d->>4,d->>5,d->>6,d->>15,d->>8,d->>9,(d->>10)::integer,d->>11,d->>7,m.id)
          RETURNING * INTO o;
      END IF;
      INSERT INTO public.midias_objetos_vinculos VALUES (d->>3,m.id,o.id);
      IF operacao='reconciliar' THEN
        INSERT INTO public.poc_audit (operador,ambiente,processo,operacao,entidade,registro,resultado,correlacao)
          VALUES (conta.id,d->>4,'midia','reconciliar_objeto','midias',m.id::text,'sucesso',gen_random_uuid());
      END IF;
      RETURN o.id;
    END
    $body$;

    CREATE FUNCTION public.poc_incidente_objeto_midia(mensagem text, assinatura text) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE d jsonb := mensagem::jsonb; o public.midias_objetos%ROWTYPE;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF d->>0 IS DISTINCT FROM 'incidente_midia' OR d->>1 IS DISTINCT FROM pg_current_xact_id()::text
        OR NOT EXISTS (SELECT FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado)
        THEN RETURN; END IF;
      SELECT * INTO o FROM public.midias_objetos WHERE id=(d->>3)::uuid;
      IF NOT FOUND THEN RETURN; END IF;
      INSERT INTO public.midias_objetos_incidentes (objeto_id) VALUES (o.id) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        INSERT INTO public.poc_audit (ambiente,processo,operacao,entidade,registro,resultado,correlacao)
          VALUES (o.ambiente,'midia','integridade_objeto','midias',o.origem::text,'bloqueado',gen_random_uuid());
      END IF;
    END
    $body$;

    CREATE FUNCTION public.poc_arquivar_midia(mensagem text, assinatura text) RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      d jsonb := mensagem::jsonb;
      m public.midias%ROWTYPE;
      conta public.users%ROWTYPE;
      estado boolean := (d->>4)::boolean;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF d->>0 IS DISTINCT FROM 'arquivo_midia' OR d->>1 IS DISTINCT FROM pg_current_xact_id()::text
        OR NOT public.poc_fronteira_objeto_midia() THEN RETURN false; END IF;
      PERFORM pg_advisory_xact_lock_shared(502052);
      SELECT * INTO conta FROM public.users WHERE id=(d->>2)::integer AND ativo FOR SHARE;
      IF NOT FOUND THEN RETURN false; END IF;
      SELECT * INTO m FROM public.midias WHERE id=(d->>3)::integer;
      IF NOT FOUND OR (conta.perfil <> 'geral' AND (conta.perfil <> 'regional' OR m.regional_id IS NULL
        OR conta.regional_id IS DISTINCT FROM m.regional_id)) THEN RETURN false; END IF;
      IF m.regional_id IS NOT NULL THEN
        PERFORM FROM public.regionais WHERE id=m.regional_id AND ativo AND (conta.perfil='geral' OR elegivel) FOR SHARE;
        IF NOT FOUND THEN RETURN false; END IF;
      END IF;
      PERFORM FROM public.midias WHERE id=m.id FOR UPDATE;
      IF NOT FOUND THEN RETURN false; END IF;
      INSERT INTO public.midias_arquivamentos AS a (midia_id,arquivada,responsavel)
        VALUES (m.id,estado,conta.id) ON CONFLICT (midia_id) DO UPDATE
        SET arquivada=excluded.arquivada,responsavel=excluded.responsavel,registrada_em=statement_timestamp()
        WHERE a.arquivada IS DISTINCT FROM excluded.arquivada;
      IF FOUND THEN
        INSERT INTO public.poc_audit (operador,ambiente,processo,operacao,entidade,regional,registro,resultado,correlacao)
          VALUES (conta.id,d->>5,'midia',CASE WHEN estado THEN 'arquivar' ELSE 'desarquivar' END,
            'midias',m.regional_id,m.id::text,'sucesso',gen_random_uuid());
      END IF;
      RETURN true;
    END
    $body$;

    CREATE FUNCTION public.poc_proteger_atribuicao_midia() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE campo text; alvo integer; dados jsonb := to_jsonb(NEW); anterior jsonb;
    BEGIN
      IF TG_OP='UPDATE' THEN anterior := to_jsonb(OLD); END IF;
      FOREACH campo IN ARRAY TG_ARGV LOOP
        alvo := (dados->>campo)::integer;
        IF alvo IS NULL OR ((anterior->>campo)::integer IS NOT DISTINCT FROM alvo
          AND coalesce(anterior->>'_parent_id',anterior->>'parent_id') IS NOT DISTINCT FROM
            coalesce(dados->>'_parent_id',dados->>'parent_id')) THEN CONTINUE; END IF;
        IF TG_TABLE_NAME IN ('eventos_galeria','filantropia_galeria') AND EXISTS (
          SELECT FROM public.midias_utilizacoes u WHERE u.entidade=replace(TG_TABLE_NAME,'_galeria','')
            AND u.contexto='galeria' AND u.registro=(dados->>'_parent_id')::integer
            AND u.item=dados->>'id' AND u.ativa
            AND CASE campo WHEN 'midia_id' THEN u.midia_id ELSE u.poster_id END=alvo
        ) THEN CONTINUE; END IF;
        IF TG_TABLE_NAME='_agenda_v' AND EXISTS (
          SELECT FROM public.agenda a WHERE a.id=(dados->>'parent_id')::integer AND
            (a.capa_midia_id=alvo OR (SELECT v.version_capa_midia_id FROM public._agenda_v v WHERE v.parent_id=a.id
              ORDER BY v.created_at DESC,v.id DESC LIMIT 1)=alvo)
        ) THEN CONTINUE; END IF;
        PERFORM FROM public.midias WHERE id=alvo FOR SHARE;
        IF EXISTS (SELECT FROM public.midias_arquivamentos WHERE midia_id=alvo AND arquivada)
          OR (TG_TABLE_NAME<>'diretoria' AND EXISTS (SELECT FROM public.midias_reaproveitamentos WHERE nacional_id=alvo)) THEN
          RAISE EXCEPTION 'Mídia indisponível para esta atribuição.' USING ERRCODE='23514';
        END IF;
      END LOOP;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE OF capa_midia_id ON public.regionais
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('capa_midia_id');
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE OF capa_midia_id ON public.diretoria
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('capa_midia_id');
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE OF foto_midia_id ON public.membros
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('foto_midia_id');
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE OF capa_midia_id ON public.agenda
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('capa_midia_id');
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE ON public._agenda_v
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('version_capa_midia_id');
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE OF capa_midia_id, video_midia_id ON public.eventos
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('capa_midia_id','video_midia_id');
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE ON public.eventos_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('midia_id','poster_id');
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE ON public.filantropia_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('midia_id','poster_id');
    CREATE TRIGGER midias_atribuicao BEFORE INSERT OR UPDATE OF posterior ON public.midias
      FOR EACH ROW EXECUTE FUNCTION public.poc_proteger_atribuicao_midia('posterior');

    CREATE FUNCTION public.poc_origem_midia_impedida(versao uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      SELECT EXISTS (SELECT FROM public.midias_reaproveitamentos l JOIN public.midias m ON m.id=l.regional_id
        JOIN public.midias_revogacoes r ON r.escopo->>'midia'=m.uuid
        WHERE l.versao_nacional=versao AND (r.escopo->>'alcance'='ativo' OR
          (r.escopo->>'alcance'='versao' AND r.escopo->>'versao'=l.versao_regional::text)))
      OR EXISTS (SELECT FROM public.midias_versoes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f
        JOIN public.midias_objetos_vinculos b ON b.chave_logica=f.value->>'chave'
        JOIN public.midias_objetos_incidentes i ON i.objeto_id=b.objeto_id WHERE v.id=versao)
    $body$;

    CREATE VIEW public.midias_cota_exp WITH (security_invoker = true) AS
      SELECT m.id,m.regional_id,m.tamanho,
        m.fase IN ('reservada','recebendo') AND coalesce(m.expira>now(),false) AS reservada,
        m.digest IS NOT NULL OR EXISTS (SELECT FROM public.midias_objetos_vinculos v
          WHERE v.chave_logica='privado/originais/' || m.uuid) AS utilizada
      FROM public.midias m;

    ALTER FUNCTION public.poc_audit_mutation() SET search_path = pg_catalog, public, pg_temp;

    CREATE FUNCTION public.poc_reaproveitar_midia(mensagem text, assinatura text) RETURNS integer
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      d jsonb := mensagem::jsonb;
      m public.midias%ROWTYPE;
      v public.midias_versoes%ROWTYPE;
      alvo integer := (d->>3)::integer;
      conta_id integer := (d->>2)::integer;
      novo integer;
      proxima uuid;
      novo_uuid uuid := gen_random_uuid();
      novo_arquivo jsonb;
      correlacao uuid := (d->>6)::uuid;
      ambiente_alvo text := d->>7;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF d->>0 IS DISTINCT FROM 'reaproveitar_midia' OR d->>1 IS DISTINCT FROM pg_current_xact_id()::text
        OR NOT public.poc_fronteira_objeto_midia() THEN RETURN NULL; END IF;
      PERFORM pg_advisory_xact_lock(502011);
      PERFORM pg_advisory_xact_lock_shared(502052);
      PERFORM FROM public.users WHERE id=conta_id AND ativo AND perfil='geral' FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT * INTO m FROM public.midias WHERE id=alvo AND regional_id IS NOT NULL AND tipo='imagem';
      IF NOT FOUND THEN RETURN NULL; END IF;
      PERFORM FROM public.regionais WHERE id=m.regional_id AND ativo FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      PERFORM FROM public.membros WHERE id=(d->>9)::integer AND ativo
        AND foto_midia_id=alvo AND regional_id=m.regional_id FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT * INTO m FROM public.midias WHERE id=alvo AND fase='pronta' AND versao_atual=(d->>4)::uuid FOR SHARE;
      IF NOT FOUND OR d->>5 IS NOT NULL AND (length(d->>5)>250 OR (d->>5) !~ '[[:alnum:]]')
        OR EXISTS (SELECT FROM public.midias_arquivamentos WHERE midia_id=alvo AND arquivada) THEN RETURN NULL; END IF;
      SELECT ver.* INTO v FROM public.midias_vigentes cur JOIN public.midias_versoes ver ON ver.id=cur.id WHERE cur.midia_id=alvo;
      IF NOT FOUND OR public.poc_uso_midia_impedido(NULL,m.uuid::uuid,v.id,NULL,NULL,NULL,NULL,NULL,NULL)
        OR NOT (v.arquivos ?& ARRAY['origem','otimizado','miniatura'])
        OR EXISTS (SELECT FROM jsonb_each(v.arquivos) f
          LEFT JOIN public.midias_objetos_vinculos b ON b.chave_logica=f.value->>'chave' AND b.midia_id=alvo
          LEFT JOIN public.midias_objetos o ON o.id=b.objeto_id
          WHERE o.id IS NULL OR o.regional_id IS DISTINCT FROM m.regional_id OR o.ambiente<>ambiente_alvo
            OR o.sha256<>f.value->>'sha256' OR o.tamanho<>(f.value->>'tamanho')::integer
            OR NOT ((d->8) ? o.id::text))
        OR (SELECT coalesce(sum(tamanho),0) FROM public.midias_cota_exp WHERE reservada OR utilizada) + m.tamanho > 536870912
        OR (SELECT coalesce(sum(tamanho),0) FROM public.midias_cota_exp WHERE regional_id IS NULL
          AND (reservada OR utilizada)) + m.tamanho > 268435456
        THEN RETURN NULL; END IF;
      SELECT jsonb_object_agg(f.key,jsonb_set(f.value,'{chave}',to_jsonb(
        CASE WHEN f.key='origem' THEN 'privado/originais/' || novo_uuid
          ELSE 'privado/derivados/' || novo_uuid || '/1/' || f.key END)))
        INTO novo_arquivo FROM jsonb_each(v.arquivos) f;
      INSERT INTO public.midias (uuid,arquivo,tipo,tamanho,operador,fase,alt,digest,mime,origem,otimizado,miniatura,largura,altura)
        VALUES (novo_uuid::text,m.arquivo,'imagem',m.tamanho,conta_id,'pronta',d->>5,m.digest,m.mime,
          novo_arquivo->'origem'->>'chave',novo_arquivo->'otimizado'->>'chave',novo_arquivo->'miniatura'->>'chave',
          v.largura,v.altura) RETURNING id INTO novo;
      INSERT INTO public.midias_versoes (midia_id,sequencia,arquivos,mime,largura,altura,confirmado_por,correlacao,origem_operacao)
        VALUES (novo,1,novo_arquivo,v.mime,v.largura,v.altura,conta_id,correlacao,'reconciliar') RETURNING id INTO proxima;
      INSERT INTO public.midias_objetos_vinculos (chave_logica,midia_id,objeto_id)
        SELECT novo_arquivo->f.key->>'chave',novo,b.objeto_id FROM jsonb_each(v.arquivos) f
        JOIN public.midias_objetos_vinculos b ON b.chave_logica=f.value->>'chave';
      UPDATE public.midias SET versao_atual=proxima WHERE id=novo;
      INSERT INTO public.midias_reaproveitamentos (nacional_id,regional_id,versao_regional,membro_id,versao_nacional,responsavel,contexto,correlacao)
        VALUES (novo,alvo,v.id,(d->>9)::integer,proxima,conta_id,'diretoria',correlacao);
      INSERT INTO public.poc_audit (operador,ambiente,processo,operacao,entidade,regional,registro,resultado,correlacao)
        VALUES (conta_id,ambiente_alvo,'midia','reaproveitar_foto','midias',m.regional_id,novo::text,'sucesso',correlacao);
      RETURN novo;
    END
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_uso_midia_impedido(uso uuid, midia uuid, versao uuid, poster uuid, versao_poster uuid,
      entidade text, registro integer, contexto text, criada timestamptz) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      SELECT public.poc_origem_midia_impedida(versao) OR public.poc_origem_midia_impedida(versao_poster) OR EXISTS (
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

    CREATE OR REPLACE FUNCTION public.poc_lock_backup() RETURNS void
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      LOCK TABLE public.users,public.users_sessions,public.regionais,public.membros,public.agenda,public._agenda_v,
        public.eventos,public.diretoria,public.midias,public.publicacoes,public.poc_audit,public.poc_security_intents,
        public.poc_security_effects,public.patentes,public.regionais_representantes,public.categorias_atividades,
        public.tipos_filantropia,public.filantropia,public.filantropia_tipos_acao,public.eventos_galeria,
        public.filantropia_galeria,public.midias_utilizacoes,public.midias_autorizacoes,public.midias_revogacoes,
        public.midias_revogacoes_evidencias,public.midias_versoes,public.midias_objetos,public.midias_objetos_vinculos,
        public.midias_objetos_incidentes,public.midias_arquivamentos,public.midias_reaproveitamentos IN SHARE MODE NOWAIT;
    $body$;

    REVOKE ALL ON public.midias_objetos, public.midias_objetos_vinculos, public.midias_objetos_incidentes,
      public.midias_arquivamentos, public.midias_reaproveitamentos FROM PUBLIC, ospapas_runtime;
    GRANT SELECT ON public.midias_objetos, public.midias_objetos_vinculos, public.midias_objetos_incidentes,
      public.midias_arquivamentos, public.midias_reaproveitamentos TO ospapas_runtime;
    REVOKE ALL ON public.midias_cota_exp FROM PUBLIC, ospapas_runtime;
    GRANT SELECT ON public.midias_cota_exp TO ospapas_runtime;
    REVOKE ALL ON FUNCTION public.poc_fronteira_objeto_midia(), public.poc_vincular_objeto_midia(text,text),
      public.poc_incidente_objeto_midia(text,text), public.poc_arquivar_midia(text,text),
      public.poc_reaproveitar_midia(text,text), public.poc_origem_midia_impedida(uuid),
      public.poc_proteger_atribuicao_midia(), public.poc_validar_objetos_da_versao() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.poc_vincular_objeto_midia(text,text),
      public.poc_incidente_objeto_midia(text,text), public.poc_arquivar_midia(text,text),
      public.poc_reaproveitar_midia(text,text) TO ospapas_runtime;
  `)
}

export async function down() {
  throw new Error('A reversão exige recuperação verificada da identidade física das mídias.')
}
