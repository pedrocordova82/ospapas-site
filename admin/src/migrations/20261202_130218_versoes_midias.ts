import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE TABLE public.midias_versoes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      midia_id integer NOT NULL REFERENCES public.midias(id),
      regional_id integer REFERENCES public.regionais(id),
      sequencia integer NOT NULL CHECK (sequencia > 0),
      anterior uuid,
      poster_midia_id integer,
      poster_versao_id uuid,
      arquivos jsonb NOT NULL,
      mime varchar NOT NULL,
      largura integer NOT NULL CHECK (largura > 0),
      altura integer NOT NULL CHECK (altura > 0),
      duracao numeric CHECK (duracao > 0),
      segundo numeric CHECK (segundo >= 0),
      confirmado_em timestamptz NOT NULL DEFAULT statement_timestamp(),
      confirmado_por integer NOT NULL REFERENCES public.users(id),
      correlacao uuid NOT NULL,
      origem_operacao text NOT NULL CHECK (origem_operacao IN ('processar','poster','reconciliar')),
      UNIQUE (midia_id, id),
      UNIQUE (midia_id, sequencia),
      CONSTRAINT versao_anterior FOREIGN KEY (midia_id, anterior) REFERENCES public.midias_versoes(midia_id, id),
      CONSTRAINT versao_poster FOREIGN KEY (poster_midia_id, poster_versao_id) REFERENCES public.midias_versoes(midia_id, id) MATCH FULL,
      CHECK ((sequencia = 1) = (anterior IS NULL))
    );
    CREATE INDEX midias_versoes_origem ON public.midias_versoes ((arquivos->'origem'->>'chave'));
    CREATE INDEX midias_versoes_otimizado ON public.midias_versoes ((arquivos->'otimizado'->>'chave'));
    CREATE INDEX midias_versoes_miniatura ON public.midias_versoes ((arquivos->'miniatura'->>'chave'));
    CREATE INDEX midias_versoes_poster ON public.midias_versoes ((arquivos->'poster'->>'chave'));
    ALTER TABLE public.midias
      ADD COLUMN versao_atual uuid,
      ADD COLUMN geracao_divulgacao bigint NOT NULL DEFAULT 0 CHECK (geracao_divulgacao >= 0),
      ADD CONSTRAINT midia_versao_atual FOREIGN KEY (id, versao_atual) REFERENCES public.midias_versoes(midia_id, id);

    CREATE FUNCTION public.poc_geracao_midia() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      IF ROW(OLD.uuid, OLD.regional_id, OLD.operador, OLD.tipo, OLD.tamanho)
        IS DISTINCT FROM ROW(NEW.uuid, NEW.regional_id, NEW.operador, NEW.tipo, NEW.tamanho)
      THEN RAISE EXCEPTION 'Identidade de mídia permanente.' USING ERRCODE = '23514'; END IF;
      NEW.geracao_divulgacao := OLD.geracao_divulgacao;
      IF ROW(OLD.versao_atual, OLD.digest, OLD.origem, OLD.otimizado, OLD.miniatura, OLD.poster, OLD.posterior,
             OLD.largura, OLD.altura, OLD.duracao, OLD.segundo, OLD.mime, OLD.publicado, OLD.alt, OLD.fase = 'pronta')
        IS DISTINCT FROM
         ROW(NEW.versao_atual, NEW.digest, NEW.origem, NEW.otimizado, NEW.miniatura, NEW.poster, NEW.posterior,
             NEW.largura, NEW.altura, NEW.duracao, NEW.segundo, NEW.mime, NEW.publicado, NEW.alt, NEW.fase = 'pronta')
      THEN NEW.geracao_divulgacao := OLD.geracao_divulgacao + 1; END IF;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER poc_geracao BEFORE UPDATE ON public.midias
      FOR EACH ROW EXECUTE FUNCTION public.poc_geracao_midia();
    CREATE FUNCTION public.poc_versao_midia_imutavel() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    BEGIN
      RAISE EXCEPTION 'Versão de mídia confirmada é imutável.' USING ERRCODE = '23514';
    END
    $body$;
    CREATE TRIGGER poc_versao_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_versoes
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_versao_midia_imutavel();

    CREATE VIEW public.midias_vigentes WITH (security_invoker = true) AS
      SELECT m.id AS midia_id, v.id, v.arquivos, v.poster_midia_id, v.poster_versao_id
      FROM public.midias m JOIN public.midias_versoes v ON v.id = m.versao_atual AND v.midia_id = m.id
      WHERE ROW(m.origem,m.digest,m.otimizado,m.miniatura,m.poster,m.posterior,m.mime,
                m.largura,m.altura,m.duracao,m.segundo) IS NOT DISTINCT FROM
            ROW(v.arquivos->'origem'->>'chave',v.arquivos->'origem'->>'sha256',
                v.arquivos->'otimizado'->>'chave',v.arquivos->'miniatura'->>'chave',v.arquivos->'poster'->>'chave',
                v.poster_midia_id::numeric,v.mime,v.largura::numeric,v.altura::numeric,v.duracao,v.segundo);

    CREATE FUNCTION public.poc_confirmar_versao_midia(alvo integer, modo text, geracao bigint, dados jsonb)
    RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      m public.midias%ROWTYPE;
      anterior public.midias_versoes%ROWTYPE;
      imagem public.midias_versoes%ROWTYPE;
      objetos jsonb := dados->'arquivos';
      referencia record;
      proxima uuid;
      solicitante integer := nullif(current_setting('poc.operador', true), '')::integer;
      correlacao uuid := nullif(current_setting('poc.correlacao', true), '')::uuid;
      imagem_id integer := (dados->>'posterior')::integer;
      nova_largura integer := (dados->>'largura')::integer;
      nova_altura integer := (dados->>'altura')::integer;
      nova_duracao numeric := (dados->>'duracao')::numeric;
    BEGIN
      SELECT * INTO m FROM public.midias WHERE id = alvo FOR UPDATE;
      IF NOT FOUND OR m.geracao_divulgacao IS DISTINCT FROM geracao OR solicitante IS NULL OR correlacao IS NULL
        OR NOT EXISTS (SELECT FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado)
        OR NOT EXISTS (SELECT FROM public.users WHERE id = solicitante AND ativo AND
          (perfil = 'geral' OR (modo <> 'reconciliar' AND perfil = 'regional' AND regional_id = m.regional_id
            AND EXISTS (SELECT FROM public.regionais WHERE id=m.regional_id AND elegivel))))
        OR (m.regional_id IS NOT NULL AND NOT EXISTS (SELECT FROM public.regionais WHERE id=m.regional_id AND ativo))
      THEN RETURN NULL; END IF;
      SELECT * INTO anterior FROM public.midias_versoes WHERE id = m.versao_atual;
      IF modo = 'processar' THEN
        IF m.fase <> 'processando' OR m.expira IS NULL OR m.expira <= clock_timestamp()
          OR m.tentativa IS DISTINCT FROM (dados->>'tentativa')::numeric
          OR solicitante IS DISTINCT FROM m.operador_processamento OR imagem_id IS NOT NULL
        THEN RETURN NULL; END IF;
      ELSIF modo = 'reconciliar' THEN
        IF m.fase <> 'pronta' OR m.versao_atual IS NOT NULL OR m.posterior IS DISTINCT FROM imagem_id::numeric
          OR ROW(m.otimizado,m.miniatura,m.poster,m.largura,m.altura,m.duracao) IS DISTINCT FROM
             ROW(objetos->'otimizado'->>'chave',objetos->'miniatura'->>'chave',objetos->'poster'->>'chave',
                 nova_largura::numeric,nova_altura::numeric,nova_duracao)
        THEN RETURN NULL; END IF;
      ELSIF modo = 'poster' THEN
        IF m.fase <> 'pronta' OR m.tipo <> 'video' OR m.publicado OR imagem_id IS NULL
          OR NOT EXISTS (SELECT FROM public.midias_vigentes WHERE midia_id = alvo)
        THEN RETURN NULL; END IF;
        objetos := anterior.arquivos;
        nova_largura := anterior.largura;
        nova_altura := anterior.altura;
        nova_duracao := anterior.duracao;
      ELSE RETURN NULL;
      END IF;

      IF imagem_id IS NOT NULL THEN
        PERFORM FROM public.midias i WHERE i.id = imagem_id AND i.tipo = 'imagem' AND i.fase = 'pronta'
          AND i.regional_id IS NOT DISTINCT FROM m.regional_id FOR SHARE;
        IF NOT FOUND OR m.tipo <> 'video' THEN RETURN NULL; END IF;
        SELECT v.* INTO imagem FROM public.midias_vigentes w JOIN public.midias_versoes v ON v.id=w.id WHERE w.midia_id=imagem_id;
        IF NOT FOUND OR imagem.id IS DISTINCT FROM (dados->>'posterVersao')::uuid THEN RETURN NULL; END IF;
      END IF;
      IF modo = 'poster' AND anterior.poster_versao_id = imagem.id THEN RETURN anterior.id; END IF;

      IF jsonb_typeof(objetos) IS DISTINCT FROM 'object' OR NOT (objetos ?& ARRAY['origem','otimizado','miniatura'])
        OR (m.tipo = 'video') IS DISTINCT FROM (objetos ? 'poster')
        OR (m.tipo = 'video') IS DISTINCT FROM (nova_duracao IS NOT NULL)
        OR m.origem IS DISTINCT FROM ('privado/originais/' || m.uuid)
        OR objetos->'origem'->>'chave' IS DISTINCT FROM m.origem
        OR objetos->'origem'->>'sha256' IS DISTINCT FROM m.digest
        OR (objetos->'origem'->>'tamanho')::numeric IS DISTINCT FROM m.tamanho
      THEN RETURN NULL; END IF;
      FOR referencia IN SELECT key AS nome, value AS meta FROM jsonb_each(objetos) LOOP
        IF referencia.nome NOT IN ('origem','otimizado','miniatura','poster')
          OR coalesce(referencia.meta->>'sha256','') !~ '^[0-9a-f]{64}$'
          OR coalesce(referencia.meta->>'tamanho','') !~ '^[1-9][0-9]{0,8}$'
          OR (referencia.meta->>'tamanho')::integer > (CASE WHEN referencia.nome IN ('miniatura','poster') OR m.tipo='imagem' THEN 20971520 ELSE 209715200 END)
          OR (referencia.nome <> 'origem' AND coalesce(referencia.meta->>'chave','') !~
            ('^privado/derivados/' || m.uuid || '/[1-9][0-9]*/' ||
              CASE WHEN referencia.nome='miniatura' AND m.tipo='video' THEN 'poster' ELSE referencia.nome END || '$'))
        THEN RETURN NULL; END IF;
      END LOOP;

      INSERT INTO public.midias_versoes (midia_id,regional_id,sequencia,anterior,poster_midia_id,poster_versao_id,
        arquivos,mime,largura,altura,duracao,segundo,confirmado_por,correlacao,origem_operacao)
      VALUES (alvo,m.regional_id,coalesce(anterior.sequencia,0)+1,anterior.id,imagem_id,imagem.id,
        objetos,m.mime,nova_largura,nova_altura,nova_duracao,m.segundo,solicitante,correlacao,modo) RETURNING id INTO proxima;
      UPDATE public.midias SET versao_atual=proxima, fase='pronta', erro=NULL, expira=NULL,
        otimizado=objetos->'otimizado'->>'chave', miniatura=objetos->'miniatura'->>'chave', poster=objetos->'poster'->>'chave',
        posterior=imagem_id, largura=nova_largura, altura=nova_altura,
        duracao=nova_duracao, updated_at=now() WHERE id=alvo;
      RETURN proxima;
    END
    $body$;

    CREATE FUNCTION public.poc_audit_evolucao_midia() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      antes jsonb;
      depois jsonb;
      principal integer := nullif(current_setting('poc.operador', true), '')::integer;
    BEGIN
      IF TG_OP = 'INSERT' THEN
        INSERT INTO public.poc_audit (operador,ambiente,regional,operacao,entidade,registro,novo,resultado,correlacao)
        VALUES (NEW.confirmado_por,coalesce(nullif(current_setting('poc.ambiente', true), ''),'dev'),
          NEW.regional_id,'criar_versao','midias_versoes',NEW.id::text,
          jsonb_build_object('midia_id',NEW.midia_id,'sequencia',NEW.sequencia,'anterior',NEW.anterior,
            'poster_versao_id',NEW.poster_versao_id,'origem_operacao',NEW.origem_operacao),'sucesso',NEW.correlacao);
        RETURN NEW;
      END IF;
      antes := jsonb_build_object('versao_atual',OLD.versao_atual,'geracao',OLD.geracao_divulgacao,'fase',OLD.fase,'erro',OLD.erro);
      depois := jsonb_build_object('versao_atual',NEW.versao_atual,'geracao',NEW.geracao_divulgacao,'fase',NEW.fase,'erro',NEW.erro);
      IF OLD.versao_atual IS DISTINCT FROM NEW.versao_atual OR OLD.geracao_divulgacao IS DISTINCT FROM NEW.geracao_divulgacao
        OR (NEW.fase = 'falhou' AND antes IS DISTINCT FROM depois) THEN
        INSERT INTO public.poc_audit (operador,processo,ambiente,regional,operacao,entidade,registro,anterior,novo,resultado,correlacao)
        VALUES (principal,CASE WHEN principal IS NULL THEN 'worker' END,
          coalesce(nullif(current_setting('poc.ambiente', true), ''),'dev'), NEW.regional_id,
          CASE WHEN NEW.versao_atual IS DISTINCT FROM OLD.versao_atual THEN 'confirmar_versao'
               WHEN NEW.fase = 'falhou' THEN 'processar' ELSE 'invalidar_divulgacao' END,
          'midias',NEW.id::text,antes,depois,CASE WHEN NEW.fase='falhou' THEN 'falha' ELSE 'sucesso' END,
          coalesce(nullif(current_setting('poc.correlacao', true), '')::uuid,gen_random_uuid()));
      END IF;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER poc_audit_evolucao AFTER UPDATE ON public.midias
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_evolucao_midia();
    CREATE TRIGGER poc_audit AFTER INSERT ON public.midias_versoes
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_evolucao_midia();

    REVOKE UPDATE ON public.midias FROM ospapas_runtime;
    REVOKE INSERT ON public.midias FROM ospapas_runtime;
    GRANT INSERT (id,uuid,arquivo,tipo,tamanho,regional_id,operador,fase,publicado,tentativa,expira,mime,alt,digest,
      origem,otimizado,miniatura,poster,erro,largura,altura,duracao,posterior,segundo,updated_at,created_at,operador_processamento)
      ON public.midias TO ospapas_runtime;
    GRANT UPDATE (arquivo,fase,publicado,tentativa,expira,mime,alt,digest,origem,otimizado,miniatura,poster,erro,
      largura,altura,duracao,posterior,segundo,updated_at,operador_processamento) ON public.midias TO ospapas_runtime;
    GRANT SELECT ON public.midias_versoes, public.midias_vigentes TO ospapas_runtime;
    REVOKE ALL ON FUNCTION public.poc_confirmar_versao_midia(integer,text,bigint,jsonb),
      public.poc_geracao_midia(), public.poc_audit_evolucao_midia(), public.poc_versao_midia_imutavel() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.poc_confirmar_versao_midia(integer,text,bigint,jsonb) TO ospapas_runtime;
  `)
}

export async function down() {
  throw new Error('Reversão de versões recusada. Use um backup verificado anterior à migração.')
}
