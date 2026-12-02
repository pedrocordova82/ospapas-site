import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION public.poc_confirmar_versao_midia(alvo integer, modo text, geracao bigint, dados jsonb)
    RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      m public.midias%ROWTYPE;
      anterior public.midias_versoes%ROWTYPE;
      imagem public.midias_versoes%ROWTYPE;
      conta public.users%ROWTYPE;
      unidade public.regionais%ROWTYPE;
      escopo integer;
      prefixo text;
      apenas_poster boolean := false;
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
      IF solicitante IS NULL OR correlacao IS NULL OR jsonb_typeof(dados) IS DISTINCT FROM 'object'
        OR current_setting('transaction_isolation') <> 'read committed' THEN RETURN NULL; END IF;

      SELECT regional_id INTO escopo FROM public.midias WHERE id=alvo;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT * INTO conta FROM public.users WHERE id=solicitante AND ativo FOR SHARE;
      IF NOT FOUND OR (conta.perfil <> 'geral' AND (modo = 'reconciliar' OR conta.perfil <> 'regional'
        OR escopo IS NULL OR conta.regional_id IS DISTINCT FROM escopo)) THEN RETURN NULL; END IF;
      IF escopo IS NOT NULL THEN
        SELECT * INTO unidade FROM public.regionais WHERE id=escopo AND ativo FOR SHARE;
        IF NOT FOUND OR (conta.perfil='regional' AND NOT unidade.elegivel) THEN RETURN NULL; END IF;
      END IF;

      SELECT * INTO m FROM public.midias WHERE id=alvo FOR UPDATE;
      IF NOT FOUND OR m.regional_id IS DISTINCT FROM escopo OR m.geracao_divulgacao IS DISTINCT FROM geracao
        THEN RETURN NULL; END IF;
      PERFORM FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      BEGIN
        LOCK TABLE public.poc_security_intents IN SHARE MODE NOWAIT;
      EXCEPTION WHEN lock_not_available THEN
        RETURN NULL;
      END;
      IF EXISTS (SELECT FROM public.poc_security_intents WHERE estado='pendente') THEN RETURN NULL; END IF;

      SELECT * INTO anterior FROM public.midias_versoes WHERE id = m.versao_atual;
      IF modo = 'processar' THEN
        IF m.fase <> 'processando' OR m.publicado OR m.expira IS NULL OR m.expira <= clock_timestamp()
          OR m.tentativa IS DISTINCT FROM (dados->>'tentativa')::numeric
          OR solicitante IS DISTINCT FROM m.operador_processamento
          OR m.tentativa < 1 OR m.tentativa <> trunc(m.tentativa)
          OR dados - ARRAY['arquivos','largura','altura','duracao','tentativa'] <> '{}'::jsonb
        THEN RETURN NULL; END IF;
        prefixo := 'privado/derivados/' || m.uuid || '/' || trunc(m.tentativa)::text || '/';
        apenas_poster := m.tipo='video' AND m.segundo IS NOT NULL AND anterior.id IS NOT NULL;
        IF apenas_poster AND (
          m.posterior IS NOT NULL OR objetos->'origem' IS DISTINCT FROM anterior.arquivos->'origem'
          OR objetos->'otimizado' IS DISTINCT FROM anterior.arquivos->'otimizado'
          OR m.otimizado IS DISTINCT FROM anterior.arquivos->'otimizado'->>'chave'
          OR ROW(m.mime,m.largura,m.altura,m.duracao) IS DISTINCT FROM
             ROW(anterior.mime,anterior.largura::numeric,anterior.altura::numeric,anterior.duracao)
          OR ROW(nova_largura,nova_altura,nova_duracao) IS DISTINCT FROM
             ROW(anterior.largura,anterior.altura,anterior.duracao)
        ) THEN RETURN NULL; END IF;
        IF m.tipo='video' AND objetos->'miniatura' IS DISTINCT FROM objetos->'poster' THEN RETURN NULL; END IF;
      ELSIF modo = 'reconciliar' THEN
        IF dados - ARRAY['arquivos','largura','altura','duracao','posterior','posterVersao'] <> '{}'::jsonb
          OR m.fase <> 'pronta' OR m.versao_atual IS NOT NULL OR m.posterior IS DISTINCT FROM imagem_id::numeric
          OR ROW(m.otimizado,m.miniatura,m.poster,m.largura,m.altura,m.duracao) IS DISTINCT FROM
             ROW(objetos->'otimizado'->>'chave',objetos->'miniatura'->>'chave',objetos->'poster'->>'chave',
                 nova_largura::numeric,nova_altura::numeric,nova_duracao)
        THEN RETURN NULL; END IF;
      ELSIF modo = 'poster' THEN
        IF dados - ARRAY['posterior','posterVersao'] <> '{}'::jsonb
          OR m.fase <> 'pronta' OR m.tipo <> 'video' OR m.publicado OR imagem_id IS NULL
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
        IF modo='processar' AND referencia.nome <> 'origem' AND NOT (apenas_poster AND referencia.nome='otimizado')
          AND referencia.meta->>'chave' IS DISTINCT FROM (prefixo ||
            CASE WHEN referencia.nome='miniatura' AND m.tipo='video' THEN 'poster' ELSE referencia.nome END)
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
  `)
}

export async function down() {
  throw new Error('A reversão removeria proteções de confirmação. Use o procedimento de restauração aprovado.')
}
