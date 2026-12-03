import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE TABLE public.midias_objetos_legados (
      midia_id integer NOT NULL REFERENCES public.midias(id),
      chave_logica text PRIMARY KEY
    );
    INSERT INTO public.midias_objetos_legados (midia_id,chave_logica)
      SELECT midia_id,chave FROM (
        SELECT m.id AS midia_id,m.uuid,unest.chave FROM public.midias m
          CROSS JOIN LATERAL unnest(ARRAY[m.origem,m.otimizado,m.miniatura,m.poster]) unest(chave)
          WHERE m.versao_atual IS NULL
        UNION SELECT m.id,m.uuid,f.value->>'chave' FROM public.midias_versoes v JOIN public.midias m ON m.id=v.midia_id
          CROSS JOIN LATERAL jsonb_each(v.arquivos) f
      ) refs WHERE (chave='privado/originais/' || uuid OR
        chave ~ ('^privado/derivados/' || uuid || '/[1-9][0-9]*/(otimizado|miniatura|poster)$'))
        AND NOT EXISTS (SELECT FROM public.midias_objetos_vinculos b WHERE b.chave_logica=chave);
    CREATE TRIGGER midias_objeto_legado_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_objetos_legados
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_versao_midia_imutavel();
    REVOKE ALL ON public.midias_objetos_legados FROM PUBLIC,ospapas_runtime;
    GRANT SELECT ON public.midias_objetos_legados TO ospapas_runtime;

    CREATE FUNCTION public.poc_confirmar_midia_fisica(mensagem text, assinatura text) RETURNS uuid
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE d jsonb := mensagem::jsonb;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF d->>0 IS DISTINCT FROM 'confirmar_objetos_midia' OR d->>1 IS DISTINCT FROM pg_current_xact_id()::text
        OR nullif(d->>6,'') IS NULL OR nullif(d->>7,'') IS NULL OR nullif(d->>8,'') IS NULL
        THEN RETURN NULL; END IF;
      PERFORM pg_advisory_xact_lock_shared(502052);
      PERFORM set_config('poc.origem_reaproveitamento','',true);
      -- O processamento privado conserva novas versões sob a revogação do ativo.
      IF (d->>3='poster' AND EXISTS (SELECT FROM public.midias m WHERE m.id=(d->>2)::integer
        AND public.poc_uso_midia_impedido(NULL,m.uuid::uuid,m.versao_atual,NULL,NULL,NULL,NULL,NULL,NULL)))
        OR EXISTS (
        SELECT FROM public.midias p WHERE p.id=(d->5->>'posterior')::integer
        AND public.poc_uso_midia_impedido(NULL,p.uuid::uuid,(d->5->>'posterVersao')::uuid,NULL,NULL,NULL,NULL,NULL,NULL))
        THEN RETURN NULL; END IF;
      PERFORM set_config('poc.destino_midia',jsonb_build_array(d->>6,d->>7,d->>8)::text,true);
      BEGIN
        RETURN public.poc_confirmar_versao_midia((d->>2)::integer,d->>3,(d->>4)::bigint,d->5);
      EXCEPTION WHEN check_violation THEN RETURN NULL;
      END;
    END
    $body$;
    REVOKE ALL ON FUNCTION public.poc_confirmar_versao_midia(integer,text,bigint,jsonb) FROM PUBLIC,ospapas_runtime;
    REVOKE ALL ON FUNCTION public.poc_confirmar_midia_fisica(text,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.poc_confirmar_midia_fisica(text,text) TO ospapas_runtime;

    CREATE OR REPLACE FUNCTION public.poc_validar_objetos_da_versao() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      destino_confirmado jsonb := nullif(current_setting('poc.destino_midia',true),'')::jsonb;
      objeto uuid;
      ramo record;
      itens jsonb;
      escopo integer;
      origem_reaproveitada integer;
    BEGIN
      IF EXISTS (SELECT FROM public.midias_reaproveitamentos l WHERE l.nacional_id=NEW.midia_id) THEN
        RAISE EXCEPTION 'A referência nacional conserva sua versão de origem.' USING ERRCODE='23514';
      END IF;
      origem_reaproveitada := nullif(current_setting('poc.origem_reaproveitamento',true),'')::integer;
      IF destino_confirmado IS NULL THEN RAISE EXCEPTION 'Destino físico da confirmação não comprovado.' USING ERRCODE='23514'; END IF;
      IF NOT (NEW.arquivos ?& ARRAY['origem','otimizado','miniatura']) THEN
        RAISE EXCEPTION 'Versão sem arquivos obrigatórios.' USING ERRCODE='23514';
      END IF;
      FOR objeto IN
        SELECT DISTINCT b.objeto_id FROM (
          SELECT value FROM jsonb_each(NEW.arquivos)
          UNION SELECT f.value FROM public.midias_versoes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f WHERE v.id=NEW.poster_versao_id
        ) arquivos JOIN public.midias_objetos_vinculos b ON b.chave_logica=arquivos.value->>'chave'
        ORDER BY b.objeto_id
      LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended(objeto::text,502054));
      END LOOP;
      FOR ramo IN
        SELECT NEW.midia_id AS midia_id, NEW.regional_id AS regional_id, NEW.arquivos AS arquivos
        UNION ALL SELECT v.midia_id,v.regional_id,v.arquivos FROM public.midias_versoes v WHERE v.id=NEW.poster_versao_id
      LOOP
        itens := ramo.arquivos;
        escopo := ramo.regional_id;
        IF ramo.midia_id=NEW.midia_id AND origem_reaproveitada IS NOT NULL THEN
          SELECT m.regional_id INTO escopo FROM public.midias m WHERE m.id=origem_reaproveitada;
        END IF;
        IF EXISTS (SELECT FROM jsonb_each(itens) f
          LEFT JOIN public.midias_objetos_vinculos b ON b.chave_logica=f.value->>'chave'
          LEFT JOIN public.midias_objetos o ON o.id=b.objeto_id
          WHERE (o.id IS NULL AND (NEW.origem_operacao<>'reconciliar' OR origem_reaproveitada IS NOT NULL OR NOT EXISTS (
            SELECT FROM public.midias_objetos_legados l WHERE l.midia_id=ramo.midia_id AND l.chave_logica=f.value->>'chave')))
          OR (o.id IS NOT NULL AND (b.midia_id<>ramo.midia_id OR o.regional_id IS DISTINCT FROM escopo
            OR jsonb_build_array(o.ambiente,o.destino,o.bucket) IS DISTINCT FROM destino_confirmado
            OR o.sha256 IS DISTINCT FROM f.value->>'sha256' OR o.tamanho IS DISTINCT FROM (f.value->>'tamanho')::integer
            OR EXISTS (SELECT FROM public.midias_objetos_incidentes i WHERE i.objeto_id=o.id))))
          THEN RAISE EXCEPTION 'Prova incompatível com a identidade física protegida.' USING ERRCODE='23514';
        END IF;
      END LOOP;
      RETURN NEW;
    END
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_vincular_objeto_midia(mensagem text, assinatura text) RETURNS uuid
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
          AND NOT (chave_logica=m.origem AND (d->>9)=m.digest AND (d->>10)::integer=m.tamanho
            AND EXISTS (SELECT FROM public.midias_objetos_legados l WHERE l.midia_id=m.id AND l.chave_logica=d->>3))
        WHEN 'reconciliar' THEN conta.perfil<>'geral' OR dedup IS NOT NULL
          OR NOT EXISTS (SELECT FROM public.midias_objetos_legados l WHERE l.midia_id=m.id AND l.chave_logica=d->>3)
          OR NOT EXISTS (SELECT FROM public.midias_versoes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f
            WHERE v.midia_id=m.id AND f.value->>'chave'=chave_logica
            AND f.value->>'sha256'=d->>9 AND (f.value->>'tamanho')::integer=(d->>10)::integer)
          OR EXISTS (SELECT FROM public.midias_versoes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f
            WHERE v.midia_id=m.id AND f.value->>'chave'=chave_logica
            AND ROW(f.value->>'sha256',(f.value->>'tamanho')::integer) IS DISTINCT FROM ROW(d->>9,(d->>10)::integer))
        ELSE true END) THEN RETURN NULL; END IF;
      SELECT v.objeto_id INTO existente FROM public.midias_objetos_vinculos v WHERE v.chave_logica=d->>3;
      IF FOUND THEN RETURN NULL; END IF;
      IF dedup IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(dedup::text,502054));
        SELECT * INTO o FROM public.midias_objetos p WHERE p.id=dedup AND p.regional_id IS NOT DISTINCT FROM m.regional_id
          AND p.chave=d->>15 AND ROW(p.ambiente,p.destino,p.bucket,p.versao_fisica,p.sha256,p.tamanho,p.mime,p.receita)
          = ROW(d->>4,d->>5,d->>6,d->>8,d->>9,(d->>10)::integer,d->>11,d->>7)
          AND NOT EXISTS (SELECT FROM public.midias_objetos_incidentes i WHERE i.objeto_id=p.id);
        IF NOT FOUND THEN RETURN NULL; END IF;
      ELSE
        IF NOT ((operacao='reconciliar' AND d->>15=d->>3)
          OR (starts_with(d->>15,(d->>3) || '/') AND substring(d->>15,length(d->>3)+2) ~ '^[0-9a-f-]{36}$'))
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

    CREATE OR REPLACE FUNCTION public.poc_incidente_objeto_midia(mensagem text, assinatura text) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE d jsonb := mensagem::jsonb; o public.midias_objetos%ROWTYPE;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF d->>0 IS DISTINCT FROM 'incidente_midia' OR d->>1 IS DISTINCT FROM pg_current_xact_id()::text
        THEN RETURN; END IF;
      PERFORM FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Banco em quarentena de recuperação.'; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(d->>3,502054));
      SELECT * INTO o FROM public.midias_objetos WHERE id=(d->>3)::uuid;
      IF NOT FOUND THEN RETURN; END IF;
      INSERT INTO public.midias_objetos_incidentes (objeto_id) VALUES (o.id) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        INSERT INTO public.poc_audit (ambiente,processo,operacao,entidade,registro,resultado,correlacao)
          VALUES (o.ambiente,'midia','integridade_objeto','midias',o.origem::text,'bloqueado',gen_random_uuid());
      END IF;
    END
    $body$;

    CREATE FUNCTION public.poc_versao_midia_em_incidente(versao uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      SELECT EXISTS (SELECT FROM public.midias_versoes v CROSS JOIN LATERAL jsonb_each(v.arquivos) f
        JOIN public.midias_objetos_vinculos b ON b.chave_logica=f.value->>'chave'
        JOIN public.midias_objetos_incidentes i ON i.objeto_id=b.objeto_id WHERE v.id=versao)
    $body$;
    REVOKE ALL ON FUNCTION public.poc_versao_midia_em_incidente(uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.poc_versao_midia_em_incidente(uuid) TO ospapas_runtime;

    CREATE OR REPLACE FUNCTION public.poc_origem_midia_impedida(versao uuid) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      SELECT EXISTS (SELECT FROM public.midias_reaproveitamentos l JOIN public.midias m ON m.id=l.regional_id
        JOIN public.midias_revogacoes r ON r.escopo->>'midia'=m.uuid
        WHERE l.versao_nacional=versao AND (r.escopo->>'alcance'='ativo' OR
          (r.escopo->>'alcance'='versao' AND r.escopo->>'versao'=l.versao_regional::text)))
      OR public.poc_versao_midia_em_incidente(versao)
    $body$;

    CREATE OR REPLACE FUNCTION public.poc_estado_uso_midia(uso uuid, finalidade text)
      RETURNS TABLE (estado text, autorizacao uuid) LANGUAGE sql STABLE SECURITY DEFINER
      SET search_path = pg_catalog, pg_temp AS $body$
      SELECT CASE WHEN public.poc_versao_midia_em_incidente(u.versao) OR public.poc_versao_midia_em_incidente(u.poster_versao)
          THEN 'invalidada'
          WHEN public.poc_uso_midia_impedido(u.id,u.midia_uuid,u.versao,u.poster_uuid,u.poster_versao,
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

    CREATE OR REPLACE FUNCTION public.poc_reaproveitar_midia(mensagem text, assinatura text) RETURNS integer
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
      INSERT INTO public.midias_objetos_vinculos (chave_logica,midia_id,objeto_id)
        SELECT novo_arquivo->f.key->>'chave',novo,b.objeto_id FROM jsonb_each(v.arquivos) f
        JOIN public.midias_objetos_vinculos b ON b.chave_logica=f.value->>'chave';
      PERFORM set_config('poc.destino_midia',jsonb_build_array(ambiente_alvo,d->>10,d->>11)::text,true);
      PERFORM set_config('poc.origem_reaproveitamento',alvo::text,true);
      INSERT INTO public.midias_versoes (midia_id,sequencia,arquivos,mime,largura,altura,confirmado_por,correlacao,origem_operacao)
        VALUES (novo,1,novo_arquivo,v.mime,v.largura,v.altura,conta_id,correlacao,'reconciliar') RETURNING id INTO proxima;
      PERFORM set_config('poc.origem_reaproveitamento','',true);
      UPDATE public.midias SET versao_atual=proxima WHERE id=novo;
      INSERT INTO public.midias_reaproveitamentos (nacional_id,regional_id,versao_regional,membro_id,versao_nacional,responsavel,contexto,correlacao)
        VALUES (novo,alvo,v.id,(d->>9)::integer,proxima,conta_id,'diretoria',correlacao);
      INSERT INTO public.poc_audit (operador,ambiente,processo,operacao,entidade,regional,registro,resultado,correlacao)
        VALUES (conta_id,ambiente_alvo,'midia','reaproveitar_foto','midias',m.regional_id,novo::text,'sucesso',correlacao);
      RETURN novo;
    END
    $body$;
  `)
}

export async function down() {
  throw new Error('A reversão exige recuperação verificada das referências e dos incidentes de mídia.')
}
