import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    CREATE TABLE public.patentes (
      id serial PRIMARY KEY,
      codigo varchar NOT NULL UNIQUE,
      nome varchar NOT NULL,
      ordem integer NOT NULL,
      ativo boolean NOT NULL DEFAULT true,
      CONSTRAINT patentes_codigo_formato CHECK (codigo ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
    );
    INSERT INTO public.patentes (codigo, nome, ordem) VALUES
      ('nomade','Nômade',0), ('cardeal','Cardeal',1), ('bispo','Bispo',2), ('bispa','Bispa',3), ('padre','Padre',4);

    ALTER TABLE public.membros RENAME COLUMN patente TO patente_legada;
    ALTER TABLE public.membros
      ADD COLUMN patente_id integer REFERENCES public.patentes(id),
      ADD COLUMN cargo varchar,
      ADD COLUMN foto_midia_id integer REFERENCES public.midias(id),
      ADD COLUMN alt_no_uso varchar,
      ADD COLUMN ordem integer,
      ADD CONSTRAINT membros_id_regional UNIQUE (id, regional_id);
    UPDATE public.membros m SET patente_id = p.id
      FROM public.patentes p WHERE lower(btrim(m.patente_legada)) IN (lower(p.nome), p.codigo);
    CREATE INDEX membros_patente_idx ON public.membros (patente_id);
    CREATE INDEX membros_ordem_regional_idx ON public.membros (regional_id, ordem, id);

    ALTER TABLE public.diretoria
      ADD COLUMN cargo varchar,
      ADD COLUMN patente_id integer REFERENCES public.patentes(id),
      ADD COLUMN regional_id integer REFERENCES public.regionais(id),
      ADD COLUMN reaproveitado_de_id integer REFERENCES public.membros(id),
      ADD COLUMN alt_no_uso varchar,
      ADD COLUMN ordem integer;

    ALTER TABLE public.regionais RENAME COLUMN representantes TO representantes_legados;
    CREATE TABLE public.regionais_representantes (
      id varchar PRIMARY KEY,
      _order integer NOT NULL,
      _parent_id integer NOT NULL REFERENCES public.regionais(id) ON DELETE CASCADE,
      membro_id integer,
      referencia_historica varchar,
      CONSTRAINT representantes_mesma_unidade FOREIGN KEY (membro_id, _parent_id)
        REFERENCES public.membros(id, regional_id),
      CONSTRAINT representantes_origem CHECK (
        (membro_id IS NOT NULL AND referencia_historica IS NULL) OR
        (membro_id IS NULL AND nullif(btrim(referencia_historica), '') IS NOT NULL)
      )
    );
    CREATE INDEX regionais_representantes_parent_idx ON public.regionais_representantes (_parent_id, _order);
    CREATE INDEX regionais_representantes_membro_idx ON public.regionais_representantes (membro_id);
    INSERT INTO public.regionais_representantes (id, _order, _parent_id, referencia_historica)
    SELECT left(md5('representante:' || r.id || ':' || i.pos),24), i.pos, r.id, i.item->>'referenciaHistorica'
    FROM public.regionais r
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.representantes_legados) = 'array'
      THEN r.representantes_legados ELSE '[]'::jsonb END) WITH ORDINALITY AS i(item,pos)
    WHERE jsonb_typeof(i.item->'referenciaHistorica') = 'string'
      AND nullif(btrim(i.item->>'referenciaHistorica'), '') IS NOT NULL;

    GRANT SELECT, INSERT, UPDATE ON public.patentes TO ospapas_runtime;
    GRANT USAGE, SELECT ON SEQUENCE public.patentes_id_seq TO ospapas_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.regionais_representantes TO ospapas_runtime;

    CREATE FUNCTION public.poc_validar_patente() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE permitida boolean;
    BEGIN
      IF TG_TABLE_NAME = 'patentes' THEN
        IF OLD.codigo IS DISTINCT FROM NEW.codigo THEN
          RAISE EXCEPTION 'O código da patente é permanente.' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.patente_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.patente_id IS DISTINCT FROM NEW.patente_id) THEN
        SELECT ativo INTO permitida FROM public.patentes WHERE id = NEW.patente_id FOR SHARE;
        IF permitida IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'Informe uma patente ativa.' USING ERRCODE = '23514', CONSTRAINT = 'patente_ativa';
        END IF;
      END IF;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER poc_patente BEFORE INSERT OR UPDATE ON public.membros
      FOR EACH ROW EXECUTE FUNCTION public.poc_validar_patente();
    CREATE TRIGGER poc_patente BEFORE INSERT OR UPDATE ON public.diretoria
      FOR EACH ROW EXECUTE FUNCTION public.poc_validar_patente();
    CREATE TRIGGER poc_patente BEFORE UPDATE ON public.patentes
      FOR EACH ROW EXECUTE FUNCTION public.poc_validar_patente();

    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.membros
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation(
        'ativo','regional_id','patente_id','cargo','foto_midia_id','ordem');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.diretoria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation(
        'ativo','membro_id','capa_midia_id','cargo','patente_id','regional_id','reaproveitado_de_id','ordem');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.regionais
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation(
        'ativo','tipo','ordem','capa_midia_id','nome','slug','cidade','estado','pagina_propria','referencia_historica');
    CREATE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.patentes
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('codigo','nome','ordem','ativo');

    CREATE OR REPLACE FUNCTION public.poc_lock_backup() RETURNS void
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      LOCK TABLE public.users, public.users_sessions, public.regionais, public.membros,
        public.agenda, public._agenda_v, public.eventos, public.diretoria, public.midias, public.publicacoes,
        public.poc_audit, public.poc_security_intents, public.poc_security_effects,
        public.patentes, public.regionais_representantes IN SHARE MODE NOWAIT;
    $body$;
  `)
}

export async function down() {
  throw new Error('A reversão exige restaurar a cópia anterior em ambiente isolado.')
}
