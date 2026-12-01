import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE ospapas_private.coordination_key ADD COLUMN witness_key bytea
      NOT NULL DEFAULT public.gen_random_bytes(32) CHECK (octet_length(witness_key) = 32);

    ALTER FUNCTION public.poc_security_apply(text, text) RENAME TO poc_security_apply_internal;
    REVOKE ALL ON FUNCTION public.poc_security_apply_internal(text, text) FROM PUBLIC, ospapas_runtime;

    CREATE FUNCTION public.poc_security_arm_mac(target jsonb) RETURNS text
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $fn$
      SELECT encode(public.hmac(convert_to(target::text, 'UTF8'), witness_key, 'sha256'), 'hex')
      FROM ospapas_private.coordination_key WHERE id = 1
    $fn$;

    CREATE FUNCTION public.poc_security_witness(message text, signature text) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $fn$
    DECLARE data json := message::json;
    BEGIN
      PERFORM public.poc_security_assert_key(message, signature);
      IF data->>0 IS DISTINCT FROM 'witness' OR data->>2 IS NULL THEN RETURN NULL; END IF;
      RETURN (
        SELECT public.poc_security_arm_mac(jsonb_build_array(i.id::text, (data->>2)::xid8::text, i.entidade, i.registro))
        FROM public.poc_security_intents i
        WHERE i.id = (data->>1)::uuid AND i.estado = 'pendente' AND i.linhagem IS NOT NULL AND i.revisao IS NOT NULL
      );
    END
    $fn$;

    CREATE FUNCTION public.poc_security_apply(message text, signature text) RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
    AS $fn$
    DECLARE data json := message::json;
      expected text;
    BEGIN
      IF data->>0 = 'arm' THEN
        PERFORM public.poc_security_assert_key(message, signature);
        IF (data->>2)::xid8 IS DISTINCT FROM pg_current_xact_id()
          OR data->>5 IS NULL OR data->>5 !~ '^[0-9a-f]{64}$' THEN RETURN FALSE; END IF;
        expected := public.poc_security_arm_mac(jsonb_build_array(
          (data->>1)::uuid::text, (data->>2)::xid8::text, data->>3, (data->>4)::integer));
        IF expected IS NULL OR public.digest(data->>5, 'sha256') <> public.digest(expected, 'sha256')
          OR EXISTS (SELECT 1 FROM public.poc_security_effects WHERE id = (data->>1)::uuid)
        THEN RETURN FALSE; END IF;
      END IF;
      RETURN public.poc_security_apply_internal(message, signature);
    END
    $fn$;

    REVOKE ALL ON FUNCTION public.poc_security_arm_mac(jsonb), public.poc_security_witness(text, text),
      public.poc_security_apply(text, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.poc_security_witness(text, text), public.poc_security_apply(text, text)
      TO ospapas_runtime;
  `)
}

export async function down(): Promise<void> {
  throw new Error('Reverta esta migração por restauração validada, preservando as evidências.')
}
