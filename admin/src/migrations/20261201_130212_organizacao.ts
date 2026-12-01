import { sql, type MigrateUpArgs } from '@payloadcms/db-postgres'

export async function up({ db }: MigrateUpArgs) {
  await db.execute(sql`
    ALTER TABLE public.regionais
      ADD COLUMN pagina_propria boolean NOT NULL DEFAULT true,
      ADD COLUMN referencia_historica varchar,
      ADD COLUMN representantes jsonb,
      ADD COLUMN latitude numeric,
      ADD COLUMN longitude numeric,
      ADD COLUMN alt_no_uso varchar,
      ADD COLUMN elegivel boolean GENERATED ALWAYS AS (tipo <> 'subsede_representativa') STORED NOT NULL,
      ADD CONSTRAINT regionais_elegibilidade UNIQUE (id, elegivel),
      ADD CONSTRAINT regionais_coordenadas CHECK (
        (latitude IS NULL AND longitude IS NULL) OR
        (latitude IS NOT NULL AND longitude IS NOT NULL AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
      ),
      ADD CONSTRAINT regionais_ordem_inteira CHECK (ordem = trunc(ordem) AND ordem BETWEEN -2147483648 AND 2147483647);
    ALTER TABLE public.regionais ALTER COLUMN pagina_propria DROP DEFAULT;
    CREATE UNIQUE INDEX regionais_sede_nacional ON public.regionais (tipo) WHERE tipo = 'sede';

    ALTER TABLE public.users
      ADD COLUMN nome varchar,
      ADD COLUMN criado_por_id integer REFERENCES public.users(id) ON DELETE SET NULL,
      ADD COLUMN ultimo_acesso_em timestamptz,
      ADD COLUMN unidade_elegivel boolean GENERATED ALWAYS AS (true) STORED NOT NULL,
      ADD CONSTRAINT users_escopo CHECK (
        (perfil = 'geral' AND regional_id IS NULL) OR
        (perfil = 'regional' AND regional_id IS NOT NULL)
      ),
      ADD CONSTRAINT users_unidade_elegivel FOREIGN KEY (regional_id, unidade_elegivel)
        REFERENCES public.regionais(id, elegivel);
    CREATE INDEX users_criado_por_idx ON public.users (criado_por_id);

    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.users
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation('perfil','regional_id','ativo','nome','criado_por_id');
    CREATE OR REPLACE TRIGGER poc_audit AFTER INSERT OR UPDATE ON public.regionais
      FOR EACH ROW EXECUTE FUNCTION public.poc_audit_mutation(
        'ativo','tipo','ordem','capa_midia_id','nome','slug','cidade','estado','pagina_propria','representantes','referencia_historica'
      );
  `)
}

export async function down() {
  throw new Error('A reversão da estrutura organizacional exige restauração isolada do backup anterior.')
}
