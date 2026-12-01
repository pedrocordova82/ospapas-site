import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    REVOKE CREATE ON SCHEMA public FROM PUBLIC, ospapas_runtime;
    GRANT USAGE ON SCHEMA public TO ospapas_runtime;
    DO $$ BEGIN
      EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC, ospapas_runtime', current_database());
    END $$;
    CREATE EXTENSION pgcrypto WITH SCHEMA public;
    CREATE SCHEMA ospapas_private;
    REVOKE ALL ON SCHEMA ospapas_private FROM PUBLIC, ospapas_runtime;
    CREATE TABLE ospapas_private.coordination_key (
      id integer PRIMARY KEY CHECK (id = 1),
      key bytea NOT NULL CHECK (octet_length(key) = 32)
    );

    GRANT SELECT, INSERT, UPDATE ON users, regionais, membros, midias,
      agenda, eventos, diretoria, publicacoes TO ospapas_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON users_sessions, _agenda_v, payload_kv, payload_locked_documents, payload_locked_documents_rels,
      payload_preferences, payload_preferences_rels TO ospapas_runtime;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ospapas_runtime;
    GRANT SELECT ON payload_migrations, poc_recovery_guard, poc_security_intents, poc_security_effects TO ospapas_runtime;
    GRANT SELECT, INSERT ON poc_audit TO ospapas_runtime;

    ALTER FUNCTION public.poc_require_security_barrier() SECURITY DEFINER;
    ALTER FUNCTION public.poc_require_security_barrier() SET search_path = pg_catalog, pg_temp;
    REVOKE ALL ON FUNCTION public.poc_require_security_barrier(), public.poc_keep_audit(),
      public.poc_audit_mutation() FROM PUBLIC;

    CREATE FUNCTION public.poc_security_assert_key(message text, signature text) RETURNS void
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $fn$
    DECLARE expected bytea;
    BEGIN
      SELECT public.hmac(convert_to(message, 'UTF8'), key, 'sha256')
        INTO expected FROM ospapas_private.coordination_key WHERE id = 1;
      IF expected IS NULL OR signature IS NULL OR signature !~ '^[0-9a-f]{64}$'
        OR public.digest(decode(signature, 'hex'), 'sha256') <> public.digest(expected, 'sha256')
      THEN RAISE EXCEPTION 'Prova de coordenação inválida.' USING ERRCODE = '42501'; END IF;
    END
    $fn$;

    CREATE FUNCTION public.poc_security_apply(message text, signature text) RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $fn$
    DECLARE
      data json := message::json;
      action text := data->>0;
      operation uuid := (data->>1)::uuid;
    BEGIN
      PERFORM public.poc_security_assert_key(message, signature);
      CASE action
      WHEN 'init' THEN
        RETURN TRUE;
      WHEN 'register' THEN
        IF (data->>4) NOT IN ('users', 'regionais', 'membros', 'midias')
          OR (data->>3) NOT IN ('dev', 'hml', 'prd') THEN RETURN FALSE; END IF;
        INSERT INTO public.poc_security_intents (id, saida, ambiente, entidade, registro)
          VALUES (operation, (data->>2)::uuid, data->>3, data->>4, (data->>5)::integer)
          ON CONFLICT DO NOTHING;
      WHEN 'observe' THEN
        UPDATE public.poc_security_intents SET linhagem = (data->>2)::uuid, revisao = (data->>3)::bigint,
          release_observada = (data->>4)::uuid
          WHERE id = operation AND estado = 'pendente' AND linhagem IS NULL;
      WHEN 'arm' THEN
        IF (data->>2)::xid8 IS DISTINCT FROM pg_current_xact_id() THEN RETURN FALSE; END IF;
        INSERT INTO public.poc_security_effects (id, entidade, registro, xid)
          VALUES (operation, data->>3, (data->>4)::integer, pg_current_xact_id());
      WHEN 'finish' THEN
        UPDATE public.poc_security_intents i SET estado = data->>2
          WHERE i.id = operation AND i.estado = 'pendente' AND data->>2 = CASE
            WHEN EXISTS (SELECT 1 FROM public.poc_security_effects e WHERE e.id = i.id AND e.aplicado)
              THEN 'concluida' ELSE 'abortada' END;
      ELSE
        RETURN FALSE;
      END CASE;
      RETURN FOUND;
    END
    $fn$;

    CREATE FUNCTION public.poc_security_lock_intent(operation uuid, env text)
      RETURNS TABLE (id uuid, saida uuid, ambiente text, entidade text, registro integer,
        estado text, linhagem uuid, aplicado boolean)
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $fn$
      SELECT i.id, i.saida, i.ambiente, i.entidade, i.registro, i.estado, i.linhagem,
        coalesce(e.aplicado, false)
      FROM public.poc_security_intents i LEFT JOIN public.poc_security_effects e ON e.id = i.id
      WHERE i.id = operation AND i.ambiente = env FOR UPDATE OF i
    $fn$;

    CREATE FUNCTION public.poc_lock_backup() RETURNS void
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $fn$
      LOCK TABLE public.users, public.users_sessions, public.regionais, public.membros,
        public.agenda, public._agenda_v, public.eventos, public.diretoria, public.midias, public.publicacoes,
        public.poc_audit, public.poc_security_intents, public.poc_security_effects IN SHARE MODE NOWAIT;
    $fn$;

    REVOKE ALL ON FUNCTION public.poc_security_assert_key(text, text), public.poc_security_apply(text, text),
      public.poc_security_lock_intent(uuid, text), public.poc_lock_backup() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.poc_security_apply(text, text),
      public.poc_security_lock_intent(uuid, text), public.poc_lock_backup() TO ospapas_runtime;
  `)
}

export async function down(): Promise<void> {
  throw new Error('Reverta esta migração por restauração validada, preservando as evidências.')
}
