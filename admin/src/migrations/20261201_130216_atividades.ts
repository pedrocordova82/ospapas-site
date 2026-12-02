import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

const activitySeeds = [
  ['sede_aberta', 'Sede Aberta'], ['bate_e_volta', 'Bate e Volta'], ['encontro_nacional', 'Encontro Nacional'],
  ['encontro_motociclistico', 'Encontro Motociclístico'], ['aniversario', 'Aniversário'], ['confraternizacao', 'Confraternização'],
  ['acao_social', 'Ação Social'], ['inauguracao', 'Inauguração'], ['outros', 'Outros'],
] as const

const philanthropySeeds = [
  ['alimentos', 'Doação de alimentos'], ['roupas_agasalhos', 'Doação de roupas e agasalhos'],
  ['higiene', 'Doação de materiais de higiene'], ['brinquedos', 'Doação de brinquedos'],
  ['materiais_escolares', 'Doação de materiais escolares'], ['financeira', 'Doação financeira'],
  ['arrecadacao', 'Campanha de arrecadação'], ['visita_solidaria', 'Visita solidária'],
  ['inclusao_lazer', 'Inclusão e lazer'], ['voluntariado', 'Trabalho voluntário'],
  ['sangue', 'Doação de sangue'], ['outros', 'Outros'],
] as const

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    LOCK TABLE public.agenda, public.eventos IN SHARE ROW EXCLUSIVE MODE;
    DO $body$
    BEGIN
      IF EXISTS (SELECT FROM eventos WHERE compromisso_id IS NOT NULL GROUP BY compromisso_id HAVING count(*) > 1)
        OR EXISTS (SELECT FROM eventos e JOIN agenda a ON a.id = e.compromisso_id
          WHERE a.regional_id IS DISTINCT FROM e.regional_id)
      THEN RAISE EXCEPTION 'Existem vínculos legados duplicados ou de outro âmbito. Revise os dados antes de migrar.'; END IF;
    END
    $body$;
    CREATE TYPE "public"."enum_agenda_situacao" AS ENUM('a_confirmar', 'confirmado', 'adiado', 'cancelado', 'realizado');
    CREATE TYPE "public"."enum__agenda_v_version_situacao" AS ENUM('a_confirmar', 'confirmado', 'adiado', 'cancelado', 'realizado');
    CREATE TYPE "public"."enum_filantropia_galeria_divulgacao_situacao" AS ENUM('pendente', 'autorizada', 'revogada');
    CREATE TYPE "public"."enum_filantropia_galeria_divulgacao_finalidade" AS ENUM('site_institucional');
    CREATE TYPE "public"."enum_filantropia_apresentacao" AS ENUM('recente', 'historica');
    CREATE TABLE "eventos_galeria" (
      "_order" integer NOT NULL,
      "_parent_id" integer NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "midia_id" integer NOT NULL,
      "alt_no_uso" varchar,
      "poster_id" integer
    );

    CREATE TABLE "categorias_atividades" (
      "id" serial PRIMARY KEY NOT NULL,
      "codigo" varchar NOT NULL,
      "nome" varchar NOT NULL,
      "ordem" integer DEFAULT 0 NOT NULL,
      "ativo" boolean DEFAULT true NOT NULL,
      "agenda" boolean DEFAULT true NOT NULL,
      "eventos" boolean DEFAULT true NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE TABLE "tipos_filantropia" (
      "id" serial PRIMARY KEY NOT NULL,
      "codigo" varchar NOT NULL,
      "nome" varchar NOT NULL,
      "ordem" integer DEFAULT 0 NOT NULL,
      "ativo" boolean DEFAULT true NOT NULL,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    CREATE TABLE "filantropia_tipos_acao" (
      "_order" integer NOT NULL,
      "_parent_id" integer NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "tipo_id" integer NOT NULL
    );

    CREATE TABLE "filantropia_galeria" (
      "_order" integer NOT NULL,
      "_parent_id" integer NOT NULL,
      "id" varchar PRIMARY KEY NOT NULL,
      "midia_id" integer NOT NULL,
      "alt_no_uso" varchar,
      "poster_id" integer,
      "divulgacao_situacao" "enum_filantropia_galeria_divulgacao_situacao",
      "divulgacao_finalidade" "enum_filantropia_galeria_divulgacao_finalidade",
      "divulgacao_evidencia" varchar,
      "divulgacao_assinatura" varchar,
      "divulgacao_verificador_id" integer,
      "divulgacao_verificado_em" timestamp(3) with time zone
    );

    CREATE TABLE "filantropia" (
      "id" serial PRIMARY KEY NOT NULL,
      "titulo" varchar,
      "regional_id" integer,
      "ativo" boolean DEFAULT true NOT NULL,
      "cidade" varchar,
      "estado" varchar,
      "descricao" varchar,
      "periodo" jsonb,
      "instituicao" varchar,
      "apresentacao" "enum_filantropia_apresentacao",
      "responsabilidade_regional" boolean,
      "impacto" varchar,
      "quantidade_beneficiarios" numeric,
      "publico_atendido_instituicao" numeric,
      "confirmacao_evidencia" varchar,
      "confirmacao_assinatura" varchar,
      "confirmacao_verificador_id" integer,
      "confirmacao_verificado_em" timestamp(3) with time zone,
      "destaque" boolean,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );

    ALTER TABLE "eventos" ALTER COLUMN "titulo" DROP NOT NULL;
    ALTER TABLE "agenda" ADD COLUMN "categoria_id" integer;
    ALTER TABLE "agenda" ADD COLUMN "organizador" varchar;
    ALTER TABLE "agenda" ADD COLUMN "situacao" "enum_agenda_situacao";
    ALTER TABLE "agenda" ADD COLUMN "periodo" jsonb;
    ALTER TABLE "agenda" ADD COLUMN "horario" varchar;
    ALTER TABLE "agenda" ADD COLUMN "local" varchar;
    ALTER TABLE "agenda" ADD COLUMN "descricao" varchar;
    ALTER TABLE "agenda" ADD COLUMN "link_externo" varchar;
    ALTER TABLE "agenda" ADD COLUMN "link_mapa" varchar;
    ALTER TABLE "agenda" ADD COLUMN "alt_no_uso" varchar;
    ALTER TABLE "agenda" ADD COLUMN "destaque" boolean;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_categoria_id" integer;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_organizador" varchar;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_situacao" "enum__agenda_v_version_situacao";
    ALTER TABLE "_agenda_v" ADD COLUMN "version_periodo" jsonb;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_horario" varchar;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_local" varchar;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_descricao" varchar;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_link_externo" varchar;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_link_mapa" varchar;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_alt_no_uso" varchar;
    ALTER TABLE "_agenda_v" ADD COLUMN "version_destaque" boolean;
    ALTER TABLE "eventos" ADD COLUMN "categoria_id" integer;
    ALTER TABLE "eventos" ADD COLUMN "periodo" jsonb;
    ALTER TABLE "eventos" ADD COLUMN "descricao" varchar;
    ALTER TABLE "eventos" ADD COLUMN "local" varchar;
    ALTER TABLE "eventos" ADD COLUMN "alt_no_uso" varchar;
    ALTER TABLE "eventos" ADD COLUMN "cidade" varchar;
    ALTER TABLE "eventos" ADD COLUMN "estado" varchar;
    ALTER TABLE "eventos" ADD COLUMN "destaque" boolean;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "categorias_atividades_id" integer;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "tipos_filantropia_id" integer;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "filantropia_id" integer;
    ALTER TABLE "eventos_galeria" ADD CONSTRAINT "eventos_galeria_midia_id_midias_id_fk" FOREIGN KEY ("midia_id") REFERENCES "public"."midias"("id") ON DELETE RESTRICT;
    ALTER TABLE "eventos_galeria" ADD CONSTRAINT "eventos_galeria_poster_id_midias_id_fk" FOREIGN KEY ("poster_id") REFERENCES "public"."midias"("id") ON DELETE RESTRICT;
    ALTER TABLE "eventos_galeria" ADD CONSTRAINT "eventos_galeria_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."eventos"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "filantropia_tipos_acao" ADD CONSTRAINT "filantropia_tipos_acao_tipo_id_tipos_filantropia_id_fk" FOREIGN KEY ("tipo_id") REFERENCES "public"."tipos_filantropia"("id") ON DELETE RESTRICT;
    ALTER TABLE "filantropia_tipos_acao" ADD CONSTRAINT "filantropia_tipos_acao_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."filantropia"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "filantropia_galeria" ADD CONSTRAINT "filantropia_galeria_midia_id_midias_id_fk" FOREIGN KEY ("midia_id") REFERENCES "public"."midias"("id") ON DELETE RESTRICT;
    ALTER TABLE "filantropia_galeria" ADD CONSTRAINT "filantropia_galeria_poster_id_midias_id_fk" FOREIGN KEY ("poster_id") REFERENCES "public"."midias"("id") ON DELETE RESTRICT;
    ALTER TABLE "filantropia_galeria" ADD CONSTRAINT "filantropia_galeria_divulgacao_verificador_id_users_id_fk" FOREIGN KEY ("divulgacao_verificador_id") REFERENCES "public"."users"("id") ON DELETE RESTRICT;
    ALTER TABLE "filantropia_galeria" ADD CONSTRAINT "filantropia_galeria_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."filantropia"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "filantropia" ADD CONSTRAINT "filantropia_regional_id_regionais_id_fk" FOREIGN KEY ("regional_id") REFERENCES "public"."regionais"("id") ON DELETE RESTRICT;
    ALTER TABLE "filantropia" ADD CONSTRAINT "filantropia_confirmacao_verificador_id_users_id_fk" FOREIGN KEY ("confirmacao_verificador_id") REFERENCES "public"."users"("id") ON DELETE RESTRICT;
    CREATE INDEX "eventos_galeria_order_idx" ON "eventos_galeria" USING btree ("_order");
    CREATE INDEX "eventos_galeria_parent_id_idx" ON "eventos_galeria" USING btree ("_parent_id");
    CREATE INDEX "eventos_galeria_midia_idx" ON "eventos_galeria" USING btree ("midia_id");
    CREATE INDEX "eventos_galeria_poster_idx" ON "eventos_galeria" USING btree ("poster_id");
    ALTER TABLE categorias_atividades ADD CONSTRAINT categorias_atividades_codigo_key UNIQUE (codigo);
    CREATE INDEX "categorias_atividades_updated_at_idx" ON "categorias_atividades" USING btree ("updated_at");
    CREATE INDEX "categorias_atividades_created_at_idx" ON "categorias_atividades" USING btree ("created_at");
    ALTER TABLE tipos_filantropia ADD CONSTRAINT tipos_filantropia_codigo_key UNIQUE (codigo);
    CREATE INDEX "tipos_filantropia_updated_at_idx" ON "tipos_filantropia" USING btree ("updated_at");
    CREATE INDEX "tipos_filantropia_created_at_idx" ON "tipos_filantropia" USING btree ("created_at");
    CREATE INDEX "filantropia_tipos_acao_order_idx" ON "filantropia_tipos_acao" USING btree ("_order");
    CREATE INDEX "filantropia_tipos_acao_parent_id_idx" ON "filantropia_tipos_acao" USING btree ("_parent_id");
    CREATE INDEX "filantropia_tipos_acao_tipo_idx" ON "filantropia_tipos_acao" USING btree ("tipo_id");
    CREATE INDEX "filantropia_galeria_order_idx" ON "filantropia_galeria" USING btree ("_order");
    CREATE INDEX "filantropia_galeria_parent_id_idx" ON "filantropia_galeria" USING btree ("_parent_id");
    CREATE INDEX "filantropia_galeria_midia_idx" ON "filantropia_galeria" USING btree ("midia_id");
    CREATE INDEX "filantropia_galeria_poster_idx" ON "filantropia_galeria" USING btree ("poster_id");
    CREATE INDEX "filantropia_galeria_divulgacao_divulgacao_verificador_idx" ON "filantropia_galeria" USING btree ("divulgacao_verificador_id");
    CREATE INDEX "filantropia_regional_idx" ON "filantropia" USING btree ("regional_id");
    CREATE INDEX "filantropia_confirmacao_confirmacao_verificador_idx" ON "filantropia" USING btree ("confirmacao_verificador_id");
    CREATE INDEX "filantropia_updated_at_idx" ON "filantropia" USING btree ("updated_at");
    CREATE INDEX "filantropia_created_at_idx" ON "filantropia" USING btree ("created_at");
    ALTER TABLE "agenda" ADD CONSTRAINT "agenda_categoria_id_categorias_atividades_id_fk" FOREIGN KEY ("categoria_id") REFERENCES "public"."categorias_atividades"("id") ON DELETE RESTRICT;
    ALTER TABLE "_agenda_v" ADD CONSTRAINT "_agenda_v_version_categoria_id_categorias_atividades_id_fk" FOREIGN KEY ("version_categoria_id") REFERENCES "public"."categorias_atividades"("id") ON DELETE RESTRICT;
    ALTER TABLE "eventos" ADD CONSTRAINT "eventos_categoria_id_categorias_atividades_id_fk" FOREIGN KEY ("categoria_id") REFERENCES "public"."categorias_atividades"("id") ON DELETE RESTRICT;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_categorias_atividades_fk" FOREIGN KEY ("categorias_atividades_id") REFERENCES "public"."categorias_atividades"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_tipos_filantropia_fk" FOREIGN KEY ("tipos_filantropia_id") REFERENCES "public"."tipos_filantropia"("id") ON DELETE cascade ON UPDATE no action;
    ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_filantropia_fk" FOREIGN KEY ("filantropia_id") REFERENCES "public"."filantropia"("id") ON DELETE cascade ON UPDATE no action;
    CREATE INDEX "agenda_categoria_idx" ON "agenda" USING btree ("categoria_id");
    CREATE INDEX "_agenda_v_version_version_categoria_idx" ON "_agenda_v" USING btree ("version_categoria_id");
    CREATE INDEX "eventos_categoria_idx" ON "eventos" USING btree ("categoria_id");
    CREATE INDEX "payload_locked_documents_rels_categorias_atividades_id_idx" ON "payload_locked_documents_rels" USING btree ("categorias_atividades_id");
    CREATE INDEX "payload_locked_documents_rels_tipos_filantropia_id_idx" ON "payload_locked_documents_rels" USING btree ("tipos_filantropia_id");
    CREATE INDEX "payload_locked_documents_rels_filantropia_id_idx" ON "payload_locked_documents_rels" USING btree ("filantropia_id");
    ALTER TABLE eventos ADD CONSTRAINT eventos_compromisso_unico UNIQUE (compromisso_id);
    ALTER TABLE filantropia_tipos_acao ADD CONSTRAINT filantropia_tipos_distintos UNIQUE (_parent_id, tipo_id);
    ALTER TABLE filantropia ADD CONSTRAINT filantropia_quantidades CHECK (
      (quantidade_beneficiarios IS NULL OR (quantidade_beneficiarios >= 0 AND quantidade_beneficiarios = trunc(quantidade_beneficiarios)))
      AND (publico_atendido_instituicao IS NULL OR (publico_atendido_instituicao >= 0 AND publico_atendido_instituicao = trunc(publico_atendido_instituicao)))
    );

    CREATE FUNCTION public.poc_validar_catalogo_atividade() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE permitida boolean;
    BEGIN
      IF TG_TABLE_NAME IN ('categorias_atividades', 'tipos_filantropia') THEN
        IF OLD.codigo IS DISTINCT FROM NEW.codigo THEN
          RAISE EXCEPTION 'O código do catálogo é permanente.' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.categoria_id IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.categoria_id IS DISTINCT FROM NEW.categoria_id) THEN
        SELECT ativo AND CASE WHEN TG_TABLE_NAME = 'agenda' THEN agenda ELSE eventos END INTO permitida
          FROM public.categorias_atividades WHERE id = NEW.categoria_id FOR SHARE;
        IF permitida IS DISTINCT FROM true THEN
          RAISE EXCEPTION 'Categoria inativa ou incompatível com o módulo.' USING ERRCODE = '23514', CONSTRAINT = 'categoria_aplicavel';
        END IF;
      END IF;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER poc_catalogo BEFORE INSERT OR UPDATE ON agenda
      FOR EACH ROW EXECUTE FUNCTION public.poc_validar_catalogo_atividade();
    CREATE TRIGGER poc_catalogo BEFORE INSERT OR UPDATE ON eventos
      FOR EACH ROW EXECUTE FUNCTION public.poc_validar_catalogo_atividade();
    CREATE TRIGGER poc_catalogo BEFORE UPDATE ON categorias_atividades
      FOR EACH ROW EXECUTE FUNCTION public.poc_validar_catalogo_atividade();
    CREATE TRIGGER poc_catalogo BEFORE UPDATE ON tipos_filantropia
      FOR EACH ROW EXECUTE FUNCTION public.poc_validar_catalogo_atividade();

    CREATE FUNCTION public.poc_escopo_atividade() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE unidade integer;
    BEGIN
      IF TG_OP = 'UPDATE' AND NEW.regional_id IS DISTINCT FROM OLD.regional_id THEN
        RAISE EXCEPTION 'O âmbito é definido na criação.' USING ERRCODE = '23514', CONSTRAINT = 'atividade_escopo';
      END IF;
      IF TG_TABLE_NAME = 'eventos' THEN
        IF NEW.compromisso_id IS NOT NULL THEN
          SELECT regional_id INTO unidade FROM public.agenda WHERE id = NEW.compromisso_id FOR SHARE;
          IF NOT FOUND OR unidade IS DISTINCT FROM NEW.regional_id THEN
            RAISE EXCEPTION 'O compromisso precisa ter o mesmo âmbito.' USING ERRCODE = '23514', CONSTRAINT = 'atividade_escopo';
          END IF;
        END IF;
      END IF;
      RETURN NEW;
    END
    $body$;
    CREATE TRIGGER poc_escopo BEFORE UPDATE ON agenda
      FOR EACH ROW EXECUTE FUNCTION public.poc_escopo_atividade();
    CREATE TRIGGER poc_escopo BEFORE INSERT OR UPDATE ON eventos
      FOR EACH ROW EXECUTE FUNCTION public.poc_escopo_atividade();
  `)
  await db.execute(sql`
    INSERT INTO public.categorias_atividades (codigo, nome, ordem) VALUES
    ${sql.join(activitySeeds.map(([code, name], i) => sql`(${code}, ${name}, ${i + 1})`), sql`, `)};
  `)
  await db.execute(sql`
    INSERT INTO public.tipos_filantropia (codigo, nome, ordem) VALUES
    ${sql.join(philanthropySeeds.map(([code, name], i) => sql`(${code}, ${name}, ${i + 1})`), sql`, `)};
  `)
  await db.execute(sql`
    GRANT SELECT, INSERT, UPDATE ON public.categorias_atividades, public.tipos_filantropia, public.filantropia TO ospapas_runtime;
    GRANT USAGE, SELECT ON SEQUENCE public.categorias_atividades_id_seq, public.tipos_filantropia_id_seq, public.filantropia_id_seq TO ospapas_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.eventos_galeria, public.filantropia_galeria, public.filantropia_tipos_acao TO ospapas_runtime;

    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON agenda
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','_status','capa_midia_id',
        'categoria_id','situacao','periodo','horario','alt_no_uso','destaque');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON eventos
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','compromisso_id','capa_midia_id',
        'video_midia_id','categoria_id','periodo','alt_no_uso','destaque');
    CREATE TRIGGER poc_audit AFTER INSERT OR UPDATE ON categorias_atividades
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('codigo','nome','ordem','ativo','agenda','eventos');
    CREATE TRIGGER poc_audit AFTER INSERT OR UPDATE ON tipos_filantropia
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('codigo','nome','ordem','ativo');
    CREATE TRIGGER poc_audit AFTER INSERT OR UPDATE ON filantropia
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('ativo','regional_id','periodo','apresentacao',
        'impacto','quantidade_beneficiarios','publico_atendido_instituicao','confirmacao_verificador_id','confirmacao_verificado_em','destaque');

    CREATE FUNCTION public.poc_audit_ref_atividade() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $body$
    DECLARE
      prev jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
      next jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
      reference jsonb := coalesce(next, prev);
      before_values jsonb;
      after_values jsonb;
      scope integer;
      principal integer := nullif(current_setting('poc.operador', true), '')::integer;
    BEGIN
      SELECT jsonb_object_agg(key, prev->key), jsonb_object_agg(key, next->key)
        INTO before_values, after_values FROM unnest(TG_ARGV) AS key;
      IF TG_TABLE_NAME = 'eventos_galeria' THEN
        SELECT regional_id INTO scope FROM public.eventos WHERE id = (reference->>'_parent_id')::integer;
      END IF;
      INSERT INTO public.poc_audit (operador, processo, ambiente, regional, operacao, entidade, registro,
        anterior, novo, resultado, correlacao)
      VALUES (principal, CASE WHEN principal IS NULL THEN 'sistema' END,
        coalesce(nullif(current_setting('poc.ambiente', true), ''), 'dev'), scope,
        lower(TG_OP), TG_TABLE_NAME, reference->>'_parent_id', before_values, after_values, 'sucesso',
        coalesce(nullif(current_setting('poc.correlacao', true), '')::uuid, gen_random_uuid()));
      RETURN coalesce(NEW, OLD);
    END
    $body$;
    REVOKE ALL ON FUNCTION public.poc_audit_ref_atividade(), public.poc_validar_catalogo_atividade(),
      public.poc_escopo_atividade() FROM PUBLIC;
    CREATE TRIGGER poc_audit AFTER INSERT OR UPDATE OR DELETE ON eventos_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_ref_atividade('_order','midia_id','poster_id','alt_no_uso');
    CREATE TRIGGER poc_audit AFTER INSERT OR UPDATE OR DELETE ON filantropia_galeria
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_ref_atividade('_order','midia_id','poster_id','alt_no_uso',
        'divulgacao_situacao','divulgacao_finalidade','divulgacao_verificador_id','divulgacao_verificado_em');
    CREATE TRIGGER poc_audit AFTER INSERT OR UPDATE OR DELETE ON filantropia_tipos_acao
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_ref_atividade('_order','tipo_id');

    CREATE OR REPLACE FUNCTION public.poc_lock_backup() RETURNS void
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
      LOCK TABLE public.users, public.users_sessions, public.regionais, public.membros,
        public.agenda, public._agenda_v, public.eventos, public.diretoria, public.midias, public.publicacoes,
        public.poc_audit, public.poc_security_intents, public.poc_security_effects,
        public.patentes, public.regionais_representantes, public.categorias_atividades, public.tipos_filantropia,
        public.filantropia, public.filantropia_tipos_acao, public.eventos_galeria, public.filantropia_galeria
        IN SHARE MODE NOWAIT;
    $body$;
  `)
}

export async function down() {
  throw new Error('Reversão destrutiva recusada. Restaure um backup verificado da Etapa 04C.03.')
}
