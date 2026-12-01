import { type MigrateUpArgs, type MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_users_perfil" AS ENUM('geral', 'regional');
  CREATE TYPE "public"."enum_regionais_tipo" AS ENUM('sede', 'regional');
  CREATE TYPE "public"."enum_agenda_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__agenda_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_midias_tipo" AS ENUM('imagem', 'video');
  CREATE TYPE "public"."enum_midias_fase" AS ENUM('reservada', 'recebendo', 'pendente', 'processando', 'pronta', 'falhou');
  CREATE TABLE "users_sessions" (
    "_order" integer NOT NULL,
    "_parent_id" integer NOT NULL,
    "id" varchar PRIMARY KEY NOT NULL,
    "created_at" timestamp(3) with time zone,
    "expires_at" timestamp(3) with time zone NOT NULL
  );

  CREATE TABLE "users" (
    "id" serial PRIMARY KEY NOT NULL,
    "perfil" "enum_users_perfil" NOT NULL,
    "regional_id" integer,
    "ativo" boolean DEFAULT true NOT NULL,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "email" varchar NOT NULL,
    "reset_password_token" varchar,
    "reset_password_expiration" timestamp(3) with time zone,
    "salt" varchar,
    "hash" varchar,
    "reset_password_requested_at" timestamp(3) with time zone,
    "login_attempts" numeric DEFAULT 0,
    "lock_until" timestamp(3) with time zone
  );

  CREATE TABLE "regionais" (
    "id" serial PRIMARY KEY NOT NULL,
    "nome" varchar NOT NULL,
    "tipo" "enum_regionais_tipo" NOT NULL,
    "cidade" varchar,
    "estado" varchar,
    "slug" varchar NOT NULL,
    "ordem" numeric DEFAULT 0,
    "ativo" boolean DEFAULT true NOT NULL,
    "sobre" varchar,
    "whatsapp" varchar,
    "instagram" varchar,
    "endereco" varchar,
    "localizacao" varchar,
    "capa" varchar,
    "capa_midia_id" integer,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "membros" (
    "id" serial PRIMARY KEY NOT NULL,
    "titulo" varchar NOT NULL,
    "regional_id" integer NOT NULL,
    "ativo" boolean DEFAULT true NOT NULL,
    "patente" varchar,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "agenda" (
    "id" serial PRIMARY KEY NOT NULL,
    "titulo" varchar,
    "regional_id" integer,
    "ativo" boolean DEFAULT true,
    "capa_midia_id" integer,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "_status" "enum_agenda_status" DEFAULT 'draft'
  );

  CREATE TABLE "_agenda_v" (
    "id" serial PRIMARY KEY NOT NULL,
    "parent_id" integer,
    "version_titulo" varchar,
    "version_regional_id" integer,
    "version_ativo" boolean DEFAULT true,
    "version_capa_midia_id" integer,
    "version_updated_at" timestamp(3) with time zone,
    "version_created_at" timestamp(3) with time zone,
    "version__status" "enum__agenda_v_version_status" DEFAULT 'draft',
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "latest" boolean
  );

  CREATE TABLE "eventos" (
    "id" serial PRIMARY KEY NOT NULL,
    "titulo" varchar NOT NULL,
    "regional_id" integer,
    "ativo" boolean DEFAULT true NOT NULL,
    "compromisso_id" integer,
    "capa_midia_id" integer,
    "video_midia_id" integer,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "diretoria" (
    "id" serial PRIMARY KEY NOT NULL,
    "nome_publico" varchar NOT NULL,
    "membro_id" integer,
    "capa_midia_id" integer,
    "ativo" boolean DEFAULT true NOT NULL,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "midias" (
    "id" serial PRIMARY KEY NOT NULL,
    "uuid" varchar NOT NULL,
    "arquivo" varchar NOT NULL,
    "tipo" "enum_midias_tipo" NOT NULL,
    "tamanho" numeric NOT NULL,
    "regional_id" integer,
    "operador" numeric NOT NULL,
    "fase" "enum_midias_fase" DEFAULT 'reservada' NOT NULL,
    "publicado" boolean DEFAULT false NOT NULL,
    "tentativa" numeric DEFAULT 0 NOT NULL,
    "expira" timestamp(3) with time zone,
    "mime" varchar,
    "alt" varchar,
    "digest" varchar,
    "origem" varchar,
    "otimizado" varchar,
    "miniatura" varchar,
    "poster" varchar,
    "erro" varchar,
    "largura" numeric,
    "altura" numeric,
    "duracao" numeric,
    "posterior" numeric,
    "segundo" numeric,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "publicacoes" (
    "id" serial PRIMARY KEY NOT NULL,
    "chave" varchar NOT NULL,
    "assinatura" varchar NOT NULL,
    "release" varchar NOT NULL,
    "ambiente" varchar NOT NULL,
    "operador" numeric NOT NULL,
    "escopo" numeric,
    "etag_em_ativacao" varchar,
    "estado" varchar NOT NULL,
    "pedido" jsonb NOT NULL,
    "tentativas" numeric DEFAULT 0 NOT NULL,
    "expira" timestamp(3) with time zone,
    "erro" varchar,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "payload_kv" (
    "id" serial PRIMARY KEY NOT NULL,
    "key" varchar NOT NULL,
    "data" jsonb NOT NULL
  );

  CREATE TABLE "payload_locked_documents" (
    "id" serial PRIMARY KEY NOT NULL,
    "global_slug" varchar,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "payload_locked_documents_rels" (
    "id" serial PRIMARY KEY NOT NULL,
    "order" integer,
    "parent_id" integer NOT NULL,
    "path" varchar NOT NULL,
    "users_id" integer,
    "regionais_id" integer,
    "membros_id" integer,
    "agenda_id" integer,
    "eventos_id" integer,
    "diretoria_id" integer,
    "midias_id" integer,
    "publicacoes_id" integer
  );

  CREATE TABLE "payload_preferences" (
    "id" serial PRIMARY KEY NOT NULL,
    "key" varchar,
    "value" jsonb,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  CREATE TABLE "payload_preferences_rels" (
    "id" serial PRIMARY KEY NOT NULL,
    "order" integer,
    "parent_id" integer NOT NULL,
    "path" varchar NOT NULL,
    "users_id" integer
  );

  CREATE TABLE "payload_migrations" (
    "id" serial PRIMARY KEY NOT NULL,
    "name" varchar,
    "batch" numeric,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );

  ALTER TABLE "users_sessions" ADD CONSTRAINT "users_sessions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "users" ADD CONSTRAINT "users_regional_id_regionais_id_fk" FOREIGN KEY ("regional_id") REFERENCES "public"."regionais"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "regionais" ADD CONSTRAINT "regionais_capa_midia_id_midias_id_fk" FOREIGN KEY ("capa_midia_id") REFERENCES "public"."midias"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "membros" ADD CONSTRAINT "membros_regional_id_regionais_id_fk" FOREIGN KEY ("regional_id") REFERENCES "public"."regionais"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "agenda" ADD CONSTRAINT "agenda_regional_id_regionais_id_fk" FOREIGN KEY ("regional_id") REFERENCES "public"."regionais"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "agenda" ADD CONSTRAINT "agenda_capa_midia_id_midias_id_fk" FOREIGN KEY ("capa_midia_id") REFERENCES "public"."midias"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_agenda_v" ADD CONSTRAINT "_agenda_v_parent_id_agenda_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."agenda"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_agenda_v" ADD CONSTRAINT "_agenda_v_version_regional_id_regionais_id_fk" FOREIGN KEY ("version_regional_id") REFERENCES "public"."regionais"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_agenda_v" ADD CONSTRAINT "_agenda_v_version_capa_midia_id_midias_id_fk" FOREIGN KEY ("version_capa_midia_id") REFERENCES "public"."midias"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "eventos" ADD CONSTRAINT "eventos_regional_id_regionais_id_fk" FOREIGN KEY ("regional_id") REFERENCES "public"."regionais"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "eventos" ADD CONSTRAINT "eventos_compromisso_id_agenda_id_fk" FOREIGN KEY ("compromisso_id") REFERENCES "public"."agenda"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "eventos" ADD CONSTRAINT "eventos_capa_midia_id_midias_id_fk" FOREIGN KEY ("capa_midia_id") REFERENCES "public"."midias"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "eventos" ADD CONSTRAINT "eventos_video_midia_id_midias_id_fk" FOREIGN KEY ("video_midia_id") REFERENCES "public"."midias"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "diretoria" ADD CONSTRAINT "diretoria_membro_id_membros_id_fk" FOREIGN KEY ("membro_id") REFERENCES "public"."membros"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "diretoria" ADD CONSTRAINT "diretoria_capa_midia_id_midias_id_fk" FOREIGN KEY ("capa_midia_id") REFERENCES "public"."midias"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "midias" ADD CONSTRAINT "midias_regional_id_regionais_id_fk" FOREIGN KEY ("regional_id") REFERENCES "public"."regionais"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_locked_documents"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_regionais_fk" FOREIGN KEY ("regionais_id") REFERENCES "public"."regionais"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_membros_fk" FOREIGN KEY ("membros_id") REFERENCES "public"."membros"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_agenda_fk" FOREIGN KEY ("agenda_id") REFERENCES "public"."agenda"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_eventos_fk" FOREIGN KEY ("eventos_id") REFERENCES "public"."eventos"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_diretoria_fk" FOREIGN KEY ("diretoria_id") REFERENCES "public"."diretoria"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_midias_fk" FOREIGN KEY ("midias_id") REFERENCES "public"."midias"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_publicacoes_fk" FOREIGN KEY ("publicacoes_id") REFERENCES "public"."publicacoes"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_preferences"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_sessions_order_idx" ON "users_sessions" USING btree ("_order");
  CREATE INDEX "users_sessions_parent_id_idx" ON "users_sessions" USING btree ("_parent_id");
  CREATE INDEX "users_perfil_idx" ON "users" USING btree ("perfil");
  CREATE INDEX "users_regional_idx" ON "users" USING btree ("regional_id");
  CREATE INDEX "users_updated_at_idx" ON "users" USING btree ("updated_at");
  CREATE INDEX "users_created_at_idx" ON "users" USING btree ("created_at");
  CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");
  CREATE UNIQUE INDEX "regionais_slug_idx" ON "regionais" USING btree ("slug");
  CREATE INDEX "regionais_capa_midia_idx" ON "regionais" USING btree ("capa_midia_id");
  CREATE INDEX "regionais_updated_at_idx" ON "regionais" USING btree ("updated_at");
  CREATE INDEX "regionais_created_at_idx" ON "regionais" USING btree ("created_at");
  CREATE INDEX "membros_regional_idx" ON "membros" USING btree ("regional_id");
  CREATE INDEX "membros_updated_at_idx" ON "membros" USING btree ("updated_at");
  CREATE INDEX "membros_created_at_idx" ON "membros" USING btree ("created_at");
  CREATE INDEX "agenda_regional_idx" ON "agenda" USING btree ("regional_id");
  CREATE INDEX "agenda_capa_midia_idx" ON "agenda" USING btree ("capa_midia_id");
  CREATE INDEX "agenda_updated_at_idx" ON "agenda" USING btree ("updated_at");
  CREATE INDEX "agenda_created_at_idx" ON "agenda" USING btree ("created_at");
  CREATE INDEX "agenda__status_idx" ON "agenda" USING btree ("_status");
  CREATE INDEX "_agenda_v_parent_idx" ON "_agenda_v" USING btree ("parent_id");
  CREATE INDEX "_agenda_v_version_version_regional_idx" ON "_agenda_v" USING btree ("version_regional_id");
  CREATE INDEX "_agenda_v_version_version_capa_midia_idx" ON "_agenda_v" USING btree ("version_capa_midia_id");
  CREATE INDEX "_agenda_v_version_version_updated_at_idx" ON "_agenda_v" USING btree ("version_updated_at");
  CREATE INDEX "_agenda_v_version_version_created_at_idx" ON "_agenda_v" USING btree ("version_created_at");
  CREATE INDEX "_agenda_v_version_version__status_idx" ON "_agenda_v" USING btree ("version__status");
  CREATE INDEX "_agenda_v_created_at_idx" ON "_agenda_v" USING btree ("created_at");
  CREATE INDEX "_agenda_v_updated_at_idx" ON "_agenda_v" USING btree ("updated_at");
  CREATE INDEX "_agenda_v_latest_idx" ON "_agenda_v" USING btree ("latest");
  CREATE INDEX "eventos_regional_idx" ON "eventos" USING btree ("regional_id");
  CREATE INDEX "eventos_compromisso_idx" ON "eventos" USING btree ("compromisso_id");
  CREATE INDEX "eventos_capa_midia_idx" ON "eventos" USING btree ("capa_midia_id");
  CREATE INDEX "eventos_video_midia_idx" ON "eventos" USING btree ("video_midia_id");
  CREATE INDEX "eventos_updated_at_idx" ON "eventos" USING btree ("updated_at");
  CREATE INDEX "eventos_created_at_idx" ON "eventos" USING btree ("created_at");
  CREATE INDEX "diretoria_membro_idx" ON "diretoria" USING btree ("membro_id");
  CREATE INDEX "diretoria_capa_midia_idx" ON "diretoria" USING btree ("capa_midia_id");
  CREATE INDEX "diretoria_updated_at_idx" ON "diretoria" USING btree ("updated_at");
  CREATE INDEX "diretoria_created_at_idx" ON "diretoria" USING btree ("created_at");
  CREATE UNIQUE INDEX "midias_uuid_idx" ON "midias" USING btree ("uuid");
  CREATE INDEX "midias_regional_idx" ON "midias" USING btree ("regional_id");
  CREATE INDEX "midias_operador_idx" ON "midias" USING btree ("operador");
  CREATE INDEX "midias_fase_idx" ON "midias" USING btree ("fase");
  CREATE INDEX "midias_expira_idx" ON "midias" USING btree ("expira");
  CREATE INDEX "midias_updated_at_idx" ON "midias" USING btree ("updated_at");
  CREATE INDEX "midias_created_at_idx" ON "midias" USING btree ("created_at");
  CREATE UNIQUE INDEX "publicacoes_chave_idx" ON "publicacoes" USING btree ("chave");
  CREATE UNIQUE INDEX "publicacoes_release_idx" ON "publicacoes" USING btree ("release");
  CREATE INDEX "publicacoes_ambiente_idx" ON "publicacoes" USING btree ("ambiente");
  CREATE INDEX "publicacoes_operador_idx" ON "publicacoes" USING btree ("operador");
  CREATE INDEX "publicacoes_estado_idx" ON "publicacoes" USING btree ("estado");
  CREATE INDEX "publicacoes_updated_at_idx" ON "publicacoes" USING btree ("updated_at");
  CREATE INDEX "publicacoes_created_at_idx" ON "publicacoes" USING btree ("created_at");
  CREATE UNIQUE INDEX "payload_kv_key_idx" ON "payload_kv" USING btree ("key");
  CREATE INDEX "payload_locked_documents_global_slug_idx" ON "payload_locked_documents" USING btree ("global_slug");
  CREATE INDEX "payload_locked_documents_updated_at_idx" ON "payload_locked_documents" USING btree ("updated_at");
  CREATE INDEX "payload_locked_documents_created_at_idx" ON "payload_locked_documents" USING btree ("created_at");
  CREATE INDEX "payload_locked_documents_rels_order_idx" ON "payload_locked_documents_rels" USING btree ("order");
  CREATE INDEX "payload_locked_documents_rels_parent_idx" ON "payload_locked_documents_rels" USING btree ("parent_id");
  CREATE INDEX "payload_locked_documents_rels_path_idx" ON "payload_locked_documents_rels" USING btree ("path");
  CREATE INDEX "payload_locked_documents_rels_users_id_idx" ON "payload_locked_documents_rels" USING btree ("users_id");
  CREATE INDEX "payload_locked_documents_rels_regionais_id_idx" ON "payload_locked_documents_rels" USING btree ("regionais_id");
  CREATE INDEX "payload_locked_documents_rels_membros_id_idx" ON "payload_locked_documents_rels" USING btree ("membros_id");
  CREATE INDEX "payload_locked_documents_rels_agenda_id_idx" ON "payload_locked_documents_rels" USING btree ("agenda_id");
  CREATE INDEX "payload_locked_documents_rels_eventos_id_idx" ON "payload_locked_documents_rels" USING btree ("eventos_id");
  CREATE INDEX "payload_locked_documents_rels_diretoria_id_idx" ON "payload_locked_documents_rels" USING btree ("diretoria_id");
  CREATE INDEX "payload_locked_documents_rels_midias_id_idx" ON "payload_locked_documents_rels" USING btree ("midias_id");
  CREATE INDEX "payload_locked_documents_rels_publicacoes_id_idx" ON "payload_locked_documents_rels" USING btree ("publicacoes_id");
  CREATE INDEX "payload_preferences_key_idx" ON "payload_preferences" USING btree ("key");
  CREATE INDEX "payload_preferences_updated_at_idx" ON "payload_preferences" USING btree ("updated_at");
  CREATE INDEX "payload_preferences_created_at_idx" ON "payload_preferences" USING btree ("created_at");
  CREATE INDEX "payload_preferences_rels_order_idx" ON "payload_preferences_rels" USING btree ("order");
  CREATE INDEX "payload_preferences_rels_parent_idx" ON "payload_preferences_rels" USING btree ("parent_id");
  CREATE INDEX "payload_preferences_rels_path_idx" ON "payload_preferences_rels" USING btree ("path");
  CREATE INDEX "payload_preferences_rels_users_id_idx" ON "payload_preferences_rels" USING btree ("users_id");
  CREATE INDEX "payload_migrations_updated_at_idx" ON "payload_migrations" USING btree ("updated_at");
  CREATE INDEX "payload_migrations_created_at_idx" ON "payload_migrations" USING btree ("created_at");`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "users_sessions" CASCADE;
  DROP TABLE "users" CASCADE;
  DROP TABLE "regionais" CASCADE;
  DROP TABLE "membros" CASCADE;
  DROP TABLE "agenda" CASCADE;
  DROP TABLE "_agenda_v" CASCADE;
  DROP TABLE "eventos" CASCADE;
  DROP TABLE "diretoria" CASCADE;
  DROP TABLE "midias" CASCADE;
  DROP TABLE "publicacoes" CASCADE;
  DROP TABLE "payload_kv" CASCADE;
  DROP TABLE "payload_locked_documents" CASCADE;
  DROP TABLE "payload_locked_documents_rels" CASCADE;
  DROP TABLE "payload_preferences" CASCADE;
  DROP TABLE "payload_preferences_rels" CASCADE;
  DROP TABLE "payload_migrations" CASCADE;
  DROP TYPE "public"."enum_users_perfil";
  DROP TYPE "public"."enum_regionais_tipo";
  DROP TYPE "public"."enum_agenda_status";
  DROP TYPE "public"."enum__agenda_v_version_status";
  DROP TYPE "public"."enum_midias_tipo";
  DROP TYPE "public"."enum_midias_fase";`)
}
