import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE TABLE public.midias_retomadas (
      operacao uuid NOT NULL REFERENCES public.midias_revogacoes,
      anterior integer PRIMARY KEY REFERENCES public.publicacoes,
      execucao integer NOT NULL UNIQUE REFERENCES public.publicacoes,
      responsavel integer NOT NULL REFERENCES public.users,
      ambiente text NOT NULL CHECK (ambiente IN ('dev','hml','prd')),
      correlacao uuid NOT NULL UNIQUE,
      criada_em timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX midias_retomadas_operacao ON public.midias_retomadas(operacao,execucao DESC);
    CREATE TRIGGER midias_retomada_imutavel BEFORE UPDATE OR DELETE OR TRUNCATE ON public.midias_retomadas
      FOR EACH STATEMENT EXECUTE FUNCTION public.poc_keep_audit();

    CREATE FUNCTION public.poc_retomar_revogacao_midia(mensagem text, assinatura text) RETURNS integer
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE dados jsonb := mensagem::jsonb; job public.publicacoes%ROWTYPE; r public.midias_revogacoes%ROWTYPE;
      responsavel integer := (dados->>2)::integer; destino text := dados->>4; novo integer;
      correlacao uuid := (dados->>5)::uuid;
    BEGIN
      PERFORM public.poc_security_assert_key(mensagem,assinatura);
      IF dados->>0 <> 'retomar_midia' OR dados->>1 <> pg_current_xact_id()::text THEN RETURN NULL; END IF;
      PERFORM FROM public.users WHERE id=responsavel AND ativo AND perfil='geral' FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      PERFORM FROM public.poc_recovery_guard WHERE id=1 AND NOT bloqueado FOR SHARE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      -- A mesma trava ordena novas solicitações e a retomada na fila.
      PERFORM pg_advisory_xact_lock(502021);
      SELECT * INTO job FROM public.publicacoes WHERE id=(dados->>3)::integer AND ambiente=destino
        AND pedido->>'acao'='revogar_midia' FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT * INTO r FROM public.midias_revogacoes WHERE id=coalesce(job.pedido->>'operacao',job.release)::uuid
        AND (escopo->>'operador')::numeric=job.operador;
      IF NOT FOUND THEN RETURN NULL; END IF;
      IF job.pedido ? 'operacao' AND NOT EXISTS (
        SELECT FROM public.midias_retomadas a WHERE a.execucao=job.id AND a.operacao=r.id AND a.ambiente=destino
      ) THEN RETURN NULL; END IF;
      SELECT a.execucao INTO novo FROM public.midias_retomadas a WHERE a.anterior=job.id;
      IF FOUND THEN RETURN novo; END IF;
      IF job.estado <> 'falhou' OR job.etag_em_ativacao IS NOT NULL OR EXISTS (
        SELECT FROM public.poc_security_intents WHERE ambiente=destino AND estado='pendente'
      ) THEN RETURN NULL; END IF;
      PERFORM set_config('poc.operador',responsavel::text,true),
        set_config('poc.ambiente',destino,true),set_config('poc.correlacao',correlacao::text,true);
      -- O trigger legado de auditoria referencia o schema público por nome implícito.
      PERFORM set_config('search_path','pg_catalog,public,pg_temp',true);
      INSERT INTO public.publicacoes(chave,assinatura,release,ambiente,operador,estado,pedido)
        VALUES(gen_random_uuid()::text,gen_random_uuid()::text,gen_random_uuid()::text,destino,job.operador,
          'pendente',jsonb_build_object('acao','revogar_midia','operacao',r.id)) RETURNING id INTO novo;
      PERFORM set_config('search_path','pg_catalog,pg_temp',true);
      INSERT INTO public.midias_retomadas(operacao,anterior,execucao,responsavel,ambiente,correlacao)
        VALUES(r.id,job.id,novo,responsavel,destino,correlacao);
      INSERT INTO public.poc_audit(operador,ambiente,processo,operacao,entidade,registro,resultado,correlacao)
        VALUES(responsavel,destino,'publicacao','retomar_revogacao','midias_revogacoes',r.id::text,'sucesso',correlacao);
      RETURN novo;
    END
    $body$;

    REVOKE ALL ON public.midias_retomadas FROM PUBLIC,ospapas_runtime;
    GRANT SELECT ON public.midias_retomadas TO ospapas_runtime;
    REVOKE ALL ON FUNCTION public.poc_retomar_revogacao_midia(text,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.poc_retomar_revogacao_midia(text,text) TO ospapas_runtime;
  `)
}

export async function down() {
  throw new Error('A reversão removeria a trilha de retomada. Use a recuperação aprovada.')
}
