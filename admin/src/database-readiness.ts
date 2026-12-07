import { randomUUID } from 'node:crypto'
import { migrationNames } from './migrations/manifest.ts'
import { securityProof } from './security/database-proof.ts'
import { assertOperational, type DatabaseClient } from './security/database.ts'

export async function appliedMigrations(client: DatabaseClient) {
  const { rows: [table] } = await client.query<{ exists: boolean }>(
    "SELECT to_regclass('public.payload_migrations') IS NOT NULL AS exists",
  )
  if (!table?.exists) return []
  const { rows } = await client.query<{ name: string; batch: string | null }>(
    'SELECT name, batch::text FROM public.payload_migrations ORDER BY id',
  )
  if (rows.some(({ name, batch }, index) => name !== migrationNames[index] || !/^[1-9][0-9]*$/.test(batch ?? ''))) {
    throw new Error('Histórico de migrações incompatível.')
  }
  return rows.map(row => row.name)
}

export async function assertDatabaseReady(client: DatabaseClient) {
  try {
    const applied = await appliedMigrations(client)
    if (applied.length !== migrationNames.length) throw new Error()

    const { rows: [structure] } = await client.query<{ valid: boolean }>(`
      SELECT NOT EXISTS (
        SELECT FROM unnest(ARRAY['users_sessions', 'users', 'regionais', 'membros', 'agenda', '_agenda_v',
          'eventos', 'diretoria', 'patentes', 'categorias_atividades', 'tipos_filantropia',
          'filantropia', 'filantropia_tipos_acao', 'filantropia_galeria', 'eventos_galeria', 'regionais_representantes', 'midias', 'midias_versoes', 'midias_vigentes', 'midias_utilizacoes', 'midias_autorizacoes', 'midias_revogacoes',
          'midias_revogacoes_evidencias', 'midias_retomadas', 'midias_objetos', 'midias_objetos_vinculos',
          'midias_objetos_incidentes', 'midias_objetos_legados', 'midias_arquivamentos', 'midias_reaproveitamentos',
          'midias_politica_cotas', 'midias_cotas_unidades', 'midias_envios_cota', 'midias_cota_exp', 'midias_uso_atual', 'midias_vinculos_uso', 'publicacoes', 'payload_kv', 'payload_locked_documents',
          'payload_locked_documents_rels', 'payload_preferences', 'payload_preferences_rels', 'poc_audit',
          'poc_recovery_guard', 'poc_security_intents', 'poc_security_effects']) AS name
        WHERE to_regclass('public.' || name) IS NULL
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('agenda', 'periodo', 'jsonb', false), ('_agenda_v', 'version_periodo', 'jsonb', false),
          ('eventos', 'periodo', 'jsonb', false), ('filantropia', 'periodo', 'jsonb', false),
          ('eventos', 'revisao_galeria', 'character varying', true), ('filantropia', 'revisao_galeria', 'character varying', true),
          ('agenda', 'situacao', 'public.enum_agenda_situacao', false),
          ('_agenda_v', 'version_situacao', 'public.enum__agenda_v_version_situacao', false),
          ('filantropia', 'apresentacao', 'public.enum_filantropia_apresentacao', false),
          ('categorias_atividades', 'ordem', 'integer', true), ('tipos_filantropia', 'ordem', 'integer', true),
          ('categorias_atividades', 'agenda', 'boolean', true), ('categorias_atividades', 'eventos', 'boolean', true),
          ('filantropia', 'confirmacao_evidencia', 'character varying', false),
          ('filantropia', 'confirmacao_assinatura', 'character varying', false),
          ('filantropia_galeria', 'divulgacao_evidencia', 'character varying', false),
          ('filantropia_galeria', 'divulgacao_assinatura', 'character varying', false),
          ('filantropia_galeria', 'midia_id', 'integer', true), ('eventos_galeria', 'midia_id', 'integer', true),
          ('membros', 'patente_id', 'integer', false), ('membros', 'foto_midia_id', 'integer', false),
          ('membros', 'patente_legada', 'character varying', false), ('membros', 'alt_no_uso', 'character varying', false), ('membros', 'ordem', 'integer', false),
          ('diretoria', 'alt_no_uso', 'character varying', false), ('diretoria', 'ordem', 'integer', false),
          ('diretoria', 'cargo', 'character varying', false), ('membros', 'cargo', 'character varying', false),
          ('regionais_representantes', '_order', 'integer', true), ('regionais_representantes', 'referencia_historica', 'character varying', false),
          ('diretoria', 'patente_id', 'integer', false), ('diretoria', 'reaproveitado_de_id', 'integer', false),
          ('regionais_representantes', 'membro_id', 'integer', false), ('regionais_representantes', '_parent_id', 'integer', true),
          ('patentes', 'codigo', 'character varying', true), ('patentes', 'ordem', 'integer', true),
          ('patentes', 'ativo', 'boolean', true), ('patentes', 'nome', 'character varying', true),
          ('midias', 'versao_atual', 'uuid', false), ('midias', 'geracao_divulgacao', 'bigint', true),
          ('midias_versoes', 'id', 'uuid', true), ('midias_versoes', 'midia_id', 'integer', true),
          ('midias_versoes', 'arquivos', 'jsonb', true), ('midias_versoes', 'sequencia', 'integer', true),
          ('midias_versoes', 'poster_versao_id', 'uuid', false), ('midias_versoes', 'correlacao', 'uuid', true),
          ('midias_utilizacoes', 'id', 'uuid', true), ('midias_utilizacoes', 'revisao', 'bigint', true),
          ('midias_utilizacoes', 'midia_id', 'integer', true), ('midias_utilizacoes', 'vinculada_em', 'timestamp with time zone', true),
          ('midias_autorizacoes', 'uso_id', 'uuid', true), ('midias_autorizacoes', 'versao_id', 'uuid', true),
          ('midias_autorizacoes', 'geracao', 'bigint', true), ('midias_autorizacoes', 'poster_geracao', 'bigint', false),
          ('midias_retomadas', 'operacao', 'uuid', true), ('midias_retomadas', 'execucao', 'integer', true),
          ('midias_retomadas', 'responsavel', 'integer', true), ('midias_retomadas', 'correlacao', 'uuid', true),
          ('midias_revogacoes', 'escopo', 'jsonb', true), ('midias_revogacoes_evidencias', 'evidencia', 'text', true),
          ('midias_objetos', 'versao_fisica', 'text', true), ('midias_objetos', 'sha256', 'text', true),
          ('midias_objetos', 'tamanho', 'integer', true), ('midias_objetos', 'ambiente', 'text', true),
          ('midias_objetos', 'destino', 'text', true), ('midias_objetos', 'bucket', 'text', true),
          ('midias_objetos', 'chave', 'text', true), ('midias_objetos', 'receita', 'text', true),
          ('midias_objetos_legados', 'midia_id', 'integer', true),
          ('midias_objetos_legados', 'chave_logica', 'text', true),
          ('midias_objetos_vinculos', 'objeto_id', 'uuid', true),
          ('midias_reaproveitamentos', 'membro_id', 'integer', true),
          ('midias_reaproveitamentos', 'versao_regional', 'uuid', true),
          ('midias_reaproveitamentos', 'versao_nacional', 'uuid', true),
          ('midias_arquivamentos', 'arquivada', 'boolean', true),
          ('midias_politica_cotas','id','integer',true), ('midias_politica_cotas','revisao','bigint',true),
          ('midias_politica_cotas','global','integer',true), ('midias_politica_cotas','nacional','integer',false),
          ('midias_cotas_unidades','unidade','integer',true), ('midias_cotas_unidades','bytes','integer',true),
          ('midias_envios_cota','midia_id','integer',true), ('midias_envios_cota','tentativa','uuid',true),
          ('midias_envios_cota','registrada_em','timestamp with time zone',true),
          ('midias', 'operador_processamento', 'integer', false),
          ('users', 'nome', 'character varying', false), ('users', 'criado_por_id', 'integer', false),
          ('users', 'ultimo_acesso_em', 'timestamp with time zone', false), ('users', 'unidade_elegivel', 'boolean', true),
          ('regionais', 'pagina_propria', 'boolean', true), ('regionais', 'elegivel', 'boolean', true),
          ('regionais', 'referencia_historica', 'character varying', false),
          ('regionais', 'representantes_legados', 'jsonb', false), ('regionais', 'alt_no_uso', 'character varying', false),
          ('regionais', 'latitude', 'numeric', false), ('regionais', 'longitude', 'numeric', false),
          ('poc_audit', 'id', 'uuid', true), ('poc_audit', 'instante', 'timestamp with time zone', true),
          ('poc_audit', 'operador', 'integer', false), ('poc_audit', 'processo', 'text', false),
          ('poc_audit', 'ambiente', 'text', true), ('poc_audit', 'regional', 'integer', false),
          ('poc_audit', 'operacao', 'text', true), ('poc_audit', 'entidade', 'text', true),
          ('poc_audit', 'registro', 'text', false), ('poc_audit', 'anterior', 'jsonb', false),
          ('poc_audit', 'novo', 'jsonb', false), ('poc_audit', 'resultado', 'text', true),
          ('poc_audit', 'correlacao', 'uuid', true), ('poc_audit', 'janela', 'timestamp with time zone', false),
          ('poc_security_intents', 'id', 'uuid', true), ('poc_security_intents', 'saida', 'uuid', true),
          ('poc_security_intents', 'ambiente', 'text', true), ('poc_security_intents', 'entidade', 'text', true),
          ('poc_security_intents', 'registro', 'integer', true), ('poc_security_intents', 'linhagem', 'uuid', false),
          ('poc_security_intents', 'revisao', 'bigint', false), ('poc_security_intents', 'release_observada', 'uuid', false),
          ('poc_security_intents', 'estado', 'text', true), ('poc_security_effects', 'id', 'uuid', true),
          ('poc_security_effects', 'entidade', 'text', true), ('poc_security_effects', 'registro', 'integer', true),
          ('poc_security_effects', 'xid', 'xid8', true), ('poc_security_effects', 'aplicado', 'boolean', true),
          ('poc_recovery_guard', 'id', 'integer', true), ('poc_recovery_guard', 'bloqueado', 'boolean', true)
        ) AS c(table_name, column_name, data_type, required)
        WHERE NOT EXISTS (
          SELECT FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = to_regclass('public.' || c.table_name) AND a.attname = c.column_name
            AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = to_regtype(c.data_type)
            AND a.attnotnull = c.required
        )
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('users', 'poc_security_barrier', 'poc_require_security_barrier', 19, NULL),
          ('regionais', 'poc_security_barrier', 'poc_require_security_barrier', 19, NULL),
          ('membros', 'poc_security_barrier', 'poc_require_security_barrier', 19, NULL),
          ('midias', 'poc_security_barrier', 'poc_require_security_barrier', 19, NULL),
          ('users', 'poc_security_no_removal', 'poc_require_security_barrier', 42, NULL),
          ('regionais', 'poc_security_no_removal', 'poc_require_security_barrier', 42, NULL),
          ('membros', 'poc_security_no_removal', 'poc_require_security_barrier', 42, NULL),
          ('midias', 'poc_security_no_removal', 'poc_require_security_barrier', 42, NULL),
          ('users', 'poc_audit', 'poc_audit_mutation', 21, 'perfil,regional_id,ativo,nome,criado_por_id'),
          ('regionais', 'poc_audit', 'poc_audit_mutation', 21, 'ativo,tipo,ordem,capa_midia_id,nome,slug,cidade,estado,pagina_propria,referencia_historica'),
          ('membros', 'poc_audit', 'poc_audit_mutation', 21, 'ativo,regional_id,patente_id,cargo,foto_midia_id,ordem,titulo,alt_no_uso'),
          ('midias', 'poc_geracao', 'poc_geracao_midia', 19, NULL),
          ('midias', 'midias_guardar_cota', 'poc_guardar_cota_midia', 23, NULL),
          ('midias_objetos_vinculos', 'midias_cota_vinculo', 'poc_guardar_cota_vinculo', 7, NULL),
          ('midias_versoes', 'midias_versao_objetos', 'poc_validar_objetos_da_versao', 7, NULL),
          ('midias_objetos', 'midias_objeto_imutavel', 'poc_versao_midia_imutavel', 58, NULL),
          ('midias_objetos_vinculos', 'midias_objeto_vinculo_imutavel', 'poc_versao_midia_imutavel', 58, NULL),
          ('midias_objetos_legados', 'midias_objeto_legado_imutavel', 'poc_versao_midia_imutavel', 58, NULL),
          ('midias_objetos_incidentes', 'midias_objeto_incidente_imutavel', 'poc_versao_midia_imutavel', 58, NULL),
          ('midias_reaproveitamentos', 'midias_reaproveitamento_imutavel', 'poc_versao_midia_imutavel', 58, NULL),
          ('regionais', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'capa_midia_id'),
          ('diretoria', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'capa_midia_id'),
          ('membros', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'foto_midia_id'),
          ('agenda', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'capa_midia_id'),
          ('_agenda_v', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'version_capa_midia_id'),
          ('eventos', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'capa_midia_id,video_midia_id'),
          ('eventos_galeria', 'midias_item_galeria', 'poc_proteger_item_galeria', 23, NULL),
          ('filantropia_galeria', 'midias_item_galeria', 'poc_proteger_item_galeria', 23, NULL),
          ('eventos', 'galeria_revisao', 'poc_avancar_revisao_galeria', 23, NULL),
          ('filantropia', 'galeria_revisao', 'poc_avancar_revisao_galeria', 23, NULL),
          ('eventos_galeria', 'galeria_revisao', 'poc_avancar_revisao_galeria', 31, NULL),
          ('filantropia_galeria', 'galeria_revisao', 'poc_avancar_revisao_galeria', 31, NULL),
          ('eventos_galeria', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'midia_id,poster_id'),
          ('filantropia_galeria', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'midia_id,poster_id'),
          ('midias', 'midias_atribuicao', 'poc_proteger_atribuicao_midia', 23, 'posterior'),
          ('midias', 'poc_audit_evolucao', 'poc_audit_evolucao_midia', 17, NULL),
          ('midias_autorizacoes', 'midias_autorizacao_imutavel', 'poc_keep_audit', 58, NULL),
          ('midias_retomadas', 'midias_retomada_imutavel', 'poc_keep_audit', 58, NULL),
          ('midias_revogacoes', 'midias_revogacao_imutavel', 'poc_keep_audit', 58, NULL),
          ('midias_revogacoes_evidencias', 'midias_revogacao_evidencia_imutavel', 'poc_keep_audit', 58, NULL),
          ('midias_versoes', 'poc_versao_imutavel', 'poc_versao_midia_imutavel', 58, NULL),
          ('midias_versoes', 'poc_audit', 'poc_audit_evolucao_midia', 5, NULL),
          ('midias', 'poc_audit', 'poc_audit_mutation', 21, 'publicado,fase,posterior'),
          ('agenda', 'poc_audit', 'poc_audit_mutation', 21, 'ativo,regional_id,_status,capa_midia_id,categoria_id,situacao,periodo,horario,alt_no_uso,destaque,titulo,organizador,descricao,local'),
          ('eventos', 'poc_audit', 'poc_audit_mutation', 21, 'ativo,regional_id,compromisso_id,capa_midia_id,video_midia_id,categoria_id,periodo,alt_no_uso,destaque,titulo,descricao,local,cidade,estado'),
          ('diretoria', 'poc_audit', 'poc_audit_mutation', 21, 'ativo,membro_id,capa_midia_id,cargo,patente_id,regional_id,reaproveitado_de_id,ordem,nome_publico,alt_no_uso'),
          ('patentes', 'poc_audit', 'poc_audit_mutation', 21, 'codigo,nome,ordem,ativo'),
          ('agenda', 'poc_catalogo', 'poc_validar_catalogo_atividade', 23, NULL),
          ('eventos', 'poc_catalogo', 'poc_validar_catalogo_atividade', 23, NULL),
          ('categorias_atividades', 'poc_catalogo', 'poc_validar_catalogo_atividade', 19, NULL),
          ('tipos_filantropia', 'poc_catalogo', 'poc_validar_catalogo_atividade', 19, NULL),
          ('agenda', 'poc_escopo', 'poc_escopo_atividade', 19, NULL),
          ('eventos', 'poc_escopo', 'poc_escopo_atividade', 23, NULL),
          ('categorias_atividades', 'poc_audit', 'poc_audit_mutation', 21, 'codigo,nome,ordem,ativo,agenda,eventos'),
          ('tipos_filantropia', 'poc_audit', 'poc_audit_mutation', 21, 'codigo,nome,ordem,ativo'),
          ('filantropia', 'poc_audit', 'poc_audit_mutation', 21, 'ativo,regional_id,periodo,apresentacao,impacto,quantidade_beneficiarios,publico_atendido_instituicao,confirmacao_verificador_id,confirmacao_verificado_em,destaque,titulo,descricao,cidade,estado,instituicao,responsabilidade_regional'),
          ('eventos_galeria', 'poc_audit', 'poc_audit_ref_atividade', 29, '_order,midia_id,poster_id,alt_no_uso,id'),
          ('filantropia_galeria', 'poc_audit', 'poc_audit_ref_atividade', 29, '_order,midia_id,poster_id,alt_no_uso,divulgacao_situacao,divulgacao_finalidade,divulgacao_verificador_id,divulgacao_verificado_em,id'),
          ('filantropia_tipos_acao', 'poc_audit', 'poc_audit_ref_atividade', 29, '_order,tipo_id'),
          ('patentes', 'poc_patente', 'poc_validar_patente', 19, NULL),
          ('membros', 'poc_patente', 'poc_validar_patente', 23, NULL),
          ('diretoria', 'poc_patente', 'poc_validar_patente', 23, NULL),
          ('publicacoes', 'poc_audit', 'poc_audit_mutation', 21, 'estado,tentativas,erro'),
          ('poc_audit', 'poc_keep_audit', 'poc_keep_audit', 58, NULL)
        ) AS expected(table_name, trigger_name, function_name, event_mask, args)
        WHERE NOT EXISTS (
          SELECT FROM pg_catalog.pg_trigger
          WHERE tgrelid = to_regclass('public.' || expected.table_name)
            AND tgname = expected.trigger_name AND tgenabled IN ('O', 'A')
            AND tgfoid = to_regprocedure('public.' || expected.function_name || '()')
            AND tgtype = expected.event_mask
            AND tgargs = coalesce((
              SELECT string_agg(convert_to(field, 'UTF8') || decode('00', 'hex'), ''::bytea ORDER BY position)
              FROM unnest(string_to_array(expected.args, ',')) WITH ORDINALITY AS fields(field, position)
            ), ''::bytea)
            AND tgqual IS NULL AND NOT tgisinternal
            AND tgattr::text = CASE WHEN expected.trigger_name='midias_atribuicao'
              AND expected.table_name NOT IN ('_agenda_v','eventos_galeria','filantropia_galeria') THEN (
              SELECT string_agg(a.attnum::text, ' ' ORDER BY position)
              FROM unnest(string_to_array(expected.args, ',')) WITH ORDINALITY AS fields(field, position)
              JOIN pg_attribute a ON a.attrelid=tgrelid AND a.attname=fields.field
            ) WHEN expected.trigger_name='midias_guardar_cota' THEN (
              SELECT string_agg(a.attnum::text, ' ' ORDER BY position)
              FROM unnest(ARRAY['uuid','regional_id','tamanho','operador','digest','origem','fase','expira']) WITH ORDINALITY AS fields(field, position)
              JOIN pg_attribute a ON a.attrelid=tgrelid AND a.attname=fields.field
            ) ELSE '' END
        )
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('categorias_atividades', 'categorias_atividades_codigo_key', 'UNIQUE (codigo)', NULL),
          ('tipos_filantropia', 'tipos_filantropia_codigo_key', 'UNIQUE (codigo)', NULL),
          ('eventos', 'eventos_compromisso_unico', 'UNIQUE (compromisso_id)', NULL),
          ('filantropia_tipos_acao', 'filantropia_tipos_distintos', 'UNIQUE (_parent_id, tipo_id)', NULL),
          ('agenda', 'agenda_categoria_id_categorias_atividades_id_fk', 'FOREIGN KEY (categoria_id) REFERENCES categorias_atividades(id) ON DELETE RESTRICT', 'categorias_atividades'),
          ('eventos', 'eventos_categoria_id_categorias_atividades_id_fk', 'FOREIGN KEY (categoria_id) REFERENCES categorias_atividades(id) ON DELETE RESTRICT', 'categorias_atividades'),
          ('_agenda_v', '_agenda_v_version_categoria_id_categorias_atividades_id_fk', 'FOREIGN KEY (version_categoria_id) REFERENCES categorias_atividades(id) ON DELETE RESTRICT', 'categorias_atividades'),
          ('filantropia_tipos_acao', 'filantropia_tipos_acao_tipo_id_tipos_filantropia_id_fk', 'FOREIGN KEY (tipo_id) REFERENCES tipos_filantropia(id) ON DELETE RESTRICT', 'tipos_filantropia'),
          ('eventos_galeria', 'eventos_galeria_midia_id_midias_id_fk', 'FOREIGN KEY (midia_id) REFERENCES midias(id) ON DELETE RESTRICT', 'midias'),
          ('eventos_galeria', 'eventos_galeria_poster_id_midias_id_fk', 'FOREIGN KEY (poster_id) REFERENCES midias(id) ON DELETE RESTRICT', 'midias'),
          ('filantropia_galeria', 'filantropia_galeria_midia_id_midias_id_fk', 'FOREIGN KEY (midia_id) REFERENCES midias(id) ON DELETE RESTRICT', 'midias'),
          ('filantropia_galeria', 'filantropia_galeria_poster_id_midias_id_fk', 'FOREIGN KEY (poster_id) REFERENCES midias(id) ON DELETE RESTRICT', 'midias'),
          ('patentes', 'patentes_codigo_key', 'UNIQUE (codigo)', NULL),
          ('membros', 'membros_id_regional', 'UNIQUE (id, regional_id)', NULL),
          ('membros', 'membros_patente_id_fkey', 'FOREIGN KEY (patente_id) REFERENCES patentes(id)', 'patentes'),
          ('membros', 'membros_foto_midia_id_fkey', 'FOREIGN KEY (foto_midia_id) REFERENCES midias(id)', 'midias'),
          ('diretoria', 'diretoria_patente_id_fkey', 'FOREIGN KEY (patente_id) REFERENCES patentes(id)', 'patentes'),
          ('diretoria', 'diretoria_reaproveitado_de_id_fkey', 'FOREIGN KEY (reaproveitado_de_id) REFERENCES membros(id)', 'membros'),
          ('regionais_representantes', 'representantes_mesma_unidade', 'FOREIGN KEY (membro_id, _parent_id) REFERENCES membros(id, regional_id)', 'membros'),
          ('regionais_representantes', 'representantes_origem', 'CHECK ((((membro_id IS NOT NULL) AND (referencia_historica IS NULL)) OR ((membro_id IS NULL) AND (NULLIF(btrim((referencia_historica)::text), ''''::text) IS NOT NULL))))', NULL),
          ('regionais_representantes', 'regionais_representantes__parent_id_fkey', 'FOREIGN KEY (_parent_id) REFERENCES regionais(id) ON DELETE CASCADE', 'regionais'),
          ('diretoria', 'diretoria_regional_id_fkey', 'FOREIGN KEY (regional_id) REFERENCES regionais(id)', 'regionais'),
          ('users', 'users_escopo', 'CHECK ((((perfil = ''geral''::enum_users_perfil) AND (regional_id IS NULL)) OR ((perfil = ''regional''::enum_users_perfil) AND (regional_id IS NOT NULL))))', NULL),
          ('users', 'users_unidade_elegivel', 'FOREIGN KEY (regional_id, unidade_elegivel) REFERENCES regionais(id, elegivel)', 'regionais'),
          ('regionais', 'regionais_elegibilidade', 'UNIQUE (id, elegivel)', NULL),
          ('midias_autorizacoes', 'midias_autorizacoes_uso_id_fkey', 'FOREIGN KEY (uso_id) REFERENCES midias_utilizacoes(id)', 'midias_utilizacoes'),
          ('midias_autorizacoes', 'midias_autorizacoes_midia_id_versao_id_fkey', 'FOREIGN KEY (midia_id, versao_id) REFERENCES midias_versoes(midia_id, id)', 'midias_versoes'),
          ('midias_autorizacoes', 'midias_autorizacoes_poster_id_poster_versao_id_fkey', 'FOREIGN KEY (poster_id, poster_versao_id) REFERENCES midias_versoes(midia_id, id) MATCH FULL', 'midias_versoes'),
          ('midias_utilizacoes', 'midias_utilizacoes_entidade_registro_contexto_item_key', 'UNIQUE (entidade, registro, contexto, item)', NULL),
          ('midias_retomadas', 'midias_retomadas_pkey', 'PRIMARY KEY (anterior)', NULL),
          ('midias_retomadas', 'midias_retomadas_execucao_key', 'UNIQUE (execucao)', NULL),
          ('midias_retomadas', 'midias_retomadas_operacao_fkey', 'FOREIGN KEY (operacao) REFERENCES midias_revogacoes(id)', 'midias_revogacoes'),
          ('midias_retomadas', 'midias_retomadas_responsavel_fkey', 'FOREIGN KEY (responsavel) REFERENCES users(id)', 'users'),
          ('midias_objetos', 'midias_objetos_pkey', 'PRIMARY KEY (id)', NULL),
          ('midias_objetos', 'midias_objetos_ambiente_destino_bucket_chave_versao_fisica_key',
            'UNIQUE (ambiente, destino, bucket, chave, versao_fisica)', NULL),
          ('midias_objetos_vinculos', 'midias_objetos_vinculos_objeto_id_fkey', 'FOREIGN KEY (objeto_id) REFERENCES midias_objetos(id)', 'midias_objetos'),
          ('midias_objetos_legados', 'midias_objetos_legados_pkey', 'PRIMARY KEY (chave_logica)', NULL),
          ('midias_objetos_legados', 'midias_objetos_legados_midia_id_fkey', 'FOREIGN KEY (midia_id) REFERENCES midias(id)', 'midias'),
          ('midias_objetos_vinculos', 'midias_objetos_vinculos_pkey', 'PRIMARY KEY (chave_logica)', NULL),
          ('midias_reaproveitamentos', 'midias_reaproveitamentos_membro_id_fkey',
            'FOREIGN KEY (membro_id) REFERENCES membros(id)', 'membros'),
          ('midias_reaproveitamentos', 'midias_reaproveitamentos_regional_id_versao_regional_fkey',
            'FOREIGN KEY (regional_id, versao_regional) REFERENCES midias_versoes(midia_id, id)', 'midias_versoes'),
          ('midias_reaproveitamentos', 'midias_reaproveitamentos_nacional_id_versao_nacional_fkey',
            'FOREIGN KEY (nacional_id, versao_nacional) REFERENCES midias_versoes(midia_id, id)', 'midias_versoes'),
          ('midias_versoes', 'midias_versoes_pkey', 'PRIMARY KEY (id)', NULL),
          ('midias_versoes', 'midias_versoes_midia_id_id_key', 'UNIQUE (midia_id, id)', NULL),
          ('midias_versoes', 'midias_versoes_midia_id_sequencia_key', 'UNIQUE (midia_id, sequencia)', NULL),
          ('midias_versoes', 'midias_versoes_midia_id_fkey', 'FOREIGN KEY (midia_id) REFERENCES midias(id)', 'midias'),
          ('midias_versoes', 'versao_anterior', 'FOREIGN KEY (midia_id, anterior) REFERENCES midias_versoes(midia_id, id)', 'midias_versoes'),
          ('midias_versoes', 'versao_poster', 'FOREIGN KEY (poster_midia_id, poster_versao_id) REFERENCES midias_versoes(midia_id, id) MATCH FULL', 'midias_versoes'),
          ('midias', 'midia_versao_atual', 'FOREIGN KEY (id, versao_atual) REFERENCES midias_versoes(midia_id, id)', 'midias_versoes'),
          ('midias', 'midias_operador_processamento_fkey', 'FOREIGN KEY (operador_processamento) REFERENCES users(id)', 'users'),
          ('regionais', 'regionais_coordenadas', NULL, NULL),
          ('regionais', 'regionais_ordem_inteira', NULL, NULL)
        ) AS expected(table_name, constraint_name, definition, target)
        WHERE NOT EXISTS (
          SELECT FROM pg_constraint c WHERE c.conrelid = to_regclass('public.' || expected.table_name)
            AND c.conname = expected.constraint_name AND c.convalidated AND NOT c.condeferrable
            AND (expected.definition IS NULL OR pg_get_constraintdef(c.oid) = expected.definition)
            AND (expected.target IS NULL OR c.confrelid = to_regclass('public.' || expected.target))
        )
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('users', 'unidade_elegivel', 'true'),
          ('regionais', 'elegivel', '(tipo <> ''subsede_representativa''::enum_regionais_tipo)')
        ) AS expected(table_name, column_name, expression)
        WHERE NOT EXISTS (
          SELECT FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = to_regclass('public.' || expected.table_name)
            AND a.attname = expected.column_name AND a.attgenerated = 's'
            AND pg_get_expr(d.adbin, d.adrelid) = expected.expression
        )
      ) AND EXISTS (
        SELECT FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
        JOIN pg_am am ON am.oid = idx.relam
        WHERE i.indexrelid = to_regclass('public.regionais_sede_nacional')
          AND i.indrelid = to_regclass('public.regionais') AND am.amname = 'btree'
          AND i.indisunique AND i.indimmediate AND i.indisvalid AND i.indisready AND i.indislive
          AND i.indnatts = 1 AND i.indnkeyatts = 1
          AND pg_get_indexdef(i.indexrelid, 1, true) = 'tipo'
          AND pg_get_expr(i.indpred, i.indrelid) = '(tipo = ''sede''::enum_regionais_tipo)'
      ) AND EXISTS (
        SELECT FROM pg_catalog.pg_index i
        JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
        JOIN pg_catalog.pg_am am ON am.oid = idx.relam
        JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
        WHERE i.indexrelid = to_regclass('public.poc_security_pending')
          AND i.indrelid = to_regclass('public.poc_security_intents') AND a.attname = 'ambiente'
          AND am.amname = 'btree' AND i.indisunique AND i.indimmediate
          AND i.indisvalid AND i.indisready AND i.indislive AND i.indnatts = 1
          AND pg_get_expr(i.indpred, i.indrelid) = '(estado = ''pendente''::text)'
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('poc_versao_midia_em_incidente(uuid)', 'd318b334901fc983329633cadb56ff0cfd7f69c2527be39f879f43a7ec32bddd'),
          ('poc_confirmar_midia_fisica(text,text)', '4e6aa12a35e83c81f05993ff39db6f4bc0455190ff163796f545fd5b7ec05c20'),
          ('poc_proteger_item_galeria()', 'dabba8ed7307de106fba6eb21e1b39a035822ef10964bd98466459d23e0cfc59'),
          ('poc_avancar_revisao_galeria()', 'e135e8b5c2dad6ce05ddc17ed4c66f1922ef1dd9d7a9b9181ad2b5f06789c2a0'),
          ('poc_validar_objetos_da_versao()', '906a499364b93f680cdb163b45b9047a8a7cdeb070ec08c8bfd175464c4aa71d'),
          ('poc_arquivar_midia(text,text)', 'e7d648b14500a6ebc08ac87527d33ab49c66400267d6e5bf089a3a56d7b53d77'),
          ('poc_fronteira_objeto_midia()', '6f48de728f5a42e363ada872465724af3515951a31bec1a5fa582b7260033a43'),
          ('poc_incidente_objeto_midia(text,text)', '0e5681e470d1440d46fc743201d4a24feb72936cf32047e44e24650064114c05'),
          ('poc_origem_midia_impedida(uuid)', 'a37fd7ff4c909e8112c8a657da13c37950ad8c80613be7e6386472b7ddbdaea5'),
          ('poc_proteger_atribuicao_midia()', '352a4a4dbeaac429e6b810168ebf65ac9bb43d4bdff3a88c18b2f4cf9bf7d0ad'),
          ('poc_reaproveitar_midia(text,text)', '2402e2fa465bd3c2e80ae9aff53d6b2e181bc55f948356920fe5503d508b1462'),
          ('poc_serializar_cota_midia()', '12f61c693558ac6a0d1cd82e6608169c0c40307d558a32a3f7ad5b0fd1877251'),
          ('poc_cobrar_cota_midia(integer,numeric)', '0927d20e7c7c560d764d3fdf40172e5d554978d551d2955698fea8616b13723b'),
          ('poc_guardar_cota_midia()', 'c8c04fb6ebdd86b50b4e58c2849ade6054baa0ec98091844c388e40633b893f1'),
          ('poc_guardar_cota_vinculo()', '572ffcb323b26a0763a1ee0705b449ef9273ccb9ed3f4ef2a2ac572179697c17'),
          ('poc_politica_cotas_json()', '66520d7c0f3a53cddecd32cc25a39465546521cd9955f0962e080a91eb81fa1f'),
          ('poc_alterar_cotas(text,text)', '842b9666c4d12d1fb62fc79999bf979809567b444e9a62b449d36e77ec4377be'),
          ('poc_estado_envio_cota(text,text)', '1cf65237ab7daaed6967c323e90d28000c9aade225d29abaf4af73524b00fee5'),
          ('poc_vincular_objeto_midia(text,text)', '1889a2467a74999961e8f406803db83f383d6fb3640bbe4d30c71d61ca12f6db'),
          ('poc_exportar_autorizacoes_midia(text,text)', '8dc4763fb5fa0e75af735a645cb0a3c5427a09329769a5fbcb05349f033f907a'),
          ('poc_retomar_revogacao_midia(text,text)', 'de51790656d7cffdcff9279dddf00842b213d37c3f5ca78dfc49abd7ea5ed69e'),
          ('poc_lock_backup()', 'ffcecfb91dcbd7c54987895b9f5eb8ca1467eb6bf40507f60aeb9beab4e46ef3'),
          ('poc_sincronizar_uso_midia(text,integer)', '3cbf073c6ee9ad09355c14d6454349d86e569f31406c059f2e3ed3ca61cfef4f'),
          ('poc_atualizar_uso_midia()', '9009b39272cf6f6703823f0a13cc6457f5b49b873635e2d31aa81ed0a0711b0e'),
          ('poc_uso_midia_impedido(uuid,uuid,uuid,uuid,uuid,text,integer,text,timestamptz)', '98383cad4db4d0a79d118e726adc9b78895f646e26a8e037acb126fb2066f72e'),
          ('poc_estado_uso_midia(uuid,text)', 'd88578fa964e6f4b8e15313408b7a2d6118895df5e2a2f9d0c3bd84e0cf59810'),
          ('poc_autorizar_uso_midia(text,text)', '6882c4b912e6075b47d6aefba1be545c500303ce1e2d839c197edc73a8012507'),
          ('poc_registrar_revogacao_midia(text,text)', '1e36db4203a00b5325b2f4bad783c734e2797087c2a4bfdd8cafc2c82fe3ac6b'),
          ('poc_revogacao_para_diario(text,text)', '686a643ea584d71001b9d900d9b9574f20454881523f31618811a82461428eb4'),
          ('poc_geracao_midia()', '226cd5b9a5b634d96079e8c1b1949b41dd660565c20fb272b4e337c35d64cdb7'),
          ('poc_versao_midia_imutavel()', '5724066e8b869b29c9495a079b226e76cc02013472fcc008296fab8416c87eb0'),
          ('poc_confirmar_versao_midia(integer,text,bigint,jsonb)', '58364e11729e276311e83791d52c1d3ad53c1aa90735605880104bee46329390')
        ) AS expected(signature, digest)
        WHERE NOT EXISTS (
          SELECT FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public.' || expected.signature)
            AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = expected.digest
        )
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('midias_politica_cotas','midias_politica_cotas_id_check','CHECK ((id = 1))'),
          ('midias_politica_cotas','midias_politica_cotas_global_check','CHECK (((global >= 0) AND (global <= 536870912)))'),
          ('midias_politica_cotas','midias_politica_cotas_check','CHECK ((((nacional >= 0) AND (nacional <= 268435456)) AND (nacional <= global)))'),
          ('midias_politica_cotas','midias_politica_cotas_revisao_check','CHECK ((revisao > 0))'),
          ('midias_cotas_unidades','midias_cotas_unidades_bytes_check','CHECK (((bytes >= 0) AND (bytes <= 268435456)))'),
          ('midias_cotas_unidades','midias_cotas_unidades_unidade_fkey','FOREIGN KEY (unidade) REFERENCES regionais(id)'),
          ('midias_envios_cota','midias_envios_cota_midia_id_fkey','FOREIGN KEY (midia_id) REFERENCES midias(id)'),
          ('midias_envios_cota','midias_envios_cota_tentativa_key','UNIQUE (tentativa)')
        ) AS expected(relacao,nome,definicao)
        WHERE NOT EXISTS (SELECT FROM pg_constraint c WHERE c.conrelid=to_regclass('public.' || expected.relacao)
          AND c.conname=expected.nome AND c.convalidated AND pg_get_constraintdef(c.oid)=expected.definicao)
      ) AND EXISTS (
        SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.poc_politica_cotas_json()')
          AND NOT p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
          AND has_function_privilege(session_user,p.oid,'EXECUTE')
          AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE a.grantee<>p.proowner AND (a.grantee<>'ospapas_runtime'::regrole OR a.is_grantable))
      ) AND EXISTS (
        SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.poc_avancar_revisao_galeria()')
          AND NOT p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
          AND NOT has_function_privilege(session_user,p.oid,'EXECUTE')
      ) AND EXISTS (
        SELECT FROM pg_catalog.pg_class
        WHERE oid = 'public.midias_vigentes'::regclass AND relkind = 'v'
          AND reloptions @> ARRAY['security_invoker=true']
          AND encode(sha256(convert_to(pg_get_viewdef(oid, true), 'UTF8')), 'hex') =
            '1d2bb26d19c82345e15a93d95a89e8dc336a2a38b0d7129eecc7ae635b82c0ff'
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('midias_uso_atual','24bd6f56def94c024f2d6face550f54531018a50d1071894ac3cdecaa32f1241'),
          ('midias_vinculos_uso','2b65df0d4d7b51a1a8c24dd4ce40c9121a3d157679ba750b75ad8179265d399c'),
          ('midias_cota_exp','c3bea26590a5d5f3f7abb594a9f476f1ccc35a348eca184660b3468b83ae8725')
        ) expected(name,digest)
        WHERE NOT EXISTS (SELECT FROM pg_class c WHERE c.oid=to_regclass('public.' || expected.name)
          AND c.relkind='v' AND c.reloptions @> ARRAY['security_invoker=true']
          AND encode(sha256(convert_to(pg_get_viewdef(c.oid,true),'UTF8')),'hex')=expected.digest)
      ) AND NOT EXISTS (
        SELECT FROM unnest(ARRAY['eventos_galeria','filantropia_galeria']) AS gallery
        WHERE NOT EXISTS (SELECT FROM pg_constraint c
          WHERE c.conrelid=to_regclass('public.' || gallery) AND c.conname=gallery || '_posicao'
          AND c.convalidated AND c.condeferrable AND c.condeferred
          AND pg_get_constraintdef(c.oid)='UNIQUE (_parent_id, _order) DEFERRABLE INITIALLY DEFERRED')
      ) AND EXISTS (
        SELECT FROM pg_index i WHERE i.indexrelid=to_regclass('public.midias_objetos_dedup')
          AND i.indrelid=to_regclass('public.midias_objetos') AND i.indisvalid AND i.indisready AND i.indislive
          AND replace(pg_get_indexdef(i.indexrelid), 'ON public.midias_objetos', 'ON midias_objetos') = 'CREATE INDEX midias_objetos_dedup ON midias_objetos USING btree (ambiente, destino, bucket, regional_id, receita, sha256, tamanho, mime)'
      ) AND NOT EXISTS (
        SELECT FROM unnest(ARRAY['regionais','membros','diretoria','agenda','eventos','filantropia',
          'eventos_galeria','filantropia_galeria']) AS name
        WHERE NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.' || name)
          AND t.tgname='midias_sincronizar_uso' AND t.tgfoid=to_regprocedure('public.poc_atualizar_uso_midia()')
          AND t.tgdeferrable AND t.tginitdeferred AND t.tgenabled='O'
          AND t.tgtype=CASE WHEN name IN ('eventos_galeria','filantropia_galeria') THEN 29 ELSE 21 END)
      ) AND NOT EXISTS (
        SELECT FROM (VALUES ('poc_sincronizar_uso_midia(text,integer)',true),('poc_atualizar_uso_midia()',false),
          ('poc_uso_midia_impedido(uuid,uuid,uuid,uuid,uuid,text,integer,text,timestamptz)',true),
          ('poc_versao_midia_em_incidente(uuid)',true),
          ('poc_confirmar_midia_fisica(text,text)',true),
          ('poc_proteger_item_galeria()',false),
          ('poc_validar_objetos_da_versao()',false),
          ('poc_arquivar_midia(text,text)',true),
          ('poc_fronteira_objeto_midia()',false),
          ('poc_incidente_objeto_midia(text,text)',true),
          ('poc_origem_midia_impedida(uuid)',false),
          ('poc_proteger_atribuicao_midia()',false),
          ('poc_reaproveitar_midia(text,text)',true),
          ('poc_serializar_cota_midia()',false),('poc_cobrar_cota_midia(integer,numeric)',false),('poc_guardar_cota_midia()',false),('poc_guardar_cota_vinculo()',false),
          ('poc_alterar_cotas(text,text)',true),('poc_estado_envio_cota(text,text)',true),
          ('poc_vincular_objeto_midia(text,text)',true),
          ('poc_estado_uso_midia(uuid,text)',true),('poc_autorizar_uso_midia(text,text)',true),
          ('poc_registrar_revogacao_midia(text,text)',true),('poc_revogacao_para_diario(text,text)',true),
          ('poc_exportar_autorizacoes_midia(text,text)',true),('poc_retomar_revogacao_midia(text,text)',true)
        ) expected(signature,execute)
        WHERE NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.' || expected.signature)
          AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
          AND has_function_privilege(session_user,p.oid,'EXECUTE')=expected.execute
          AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
            WHERE a.grantee<>p.proowner AND (a.grantee<>'ospapas_runtime'::regrole OR a.is_grantable)))
      ) AND NOT EXISTS (
        SELECT FROM unnest(ARRAY['midias_autorizacoes','midias_revogacoes_evidencias']) AS name
        WHERE NOT EXISTS (SELECT FROM pg_class c WHERE c.oid=to_regclass('public.' || name) AND c.relrowsecurity
          AND NOT c.relforcerowsecurity AND NOT EXISTS (SELECT FROM pg_policy WHERE polrelid=c.oid))
      ) AND EXISTS (
        SELECT FROM pg_catalog.pg_proc p
        WHERE p.oid = to_regprocedure('public.poc_confirmar_versao_midia(integer,text,bigint,jsonb)')
          AND NOT has_function_privilege(session_user, p.oid, 'EXECUTE')
          AND NOT EXISTS (
            SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
            WHERE acl.grantee <> p.proowner
          )
      ) AND NOT EXISTS (
        SELECT FROM (VALUES
          ('poc_confirmar_versao_midia(integer,text,bigint,jsonb)', true),
          ('poc_geracao_midia()', false), ('poc_versao_midia_imutavel()', false), ('poc_audit_evolucao_midia()', false),
          ('poc_security_apply(text,text)', true), ('poc_security_apply_internal(text,text)', true),
          ('poc_security_witness(text,text)', true), ('poc_security_arm_mac(jsonb)', true),
          ('poc_security_assert_key(text,text)', true), ('poc_security_lock_intent(uuid,text)', true),
          ('poc_lock_backup()', true), ('poc_require_security_barrier()', true),
          ('poc_validar_patente()', false), ('poc_validar_catalogo_atividade()', false),
          ('poc_escopo_atividade()', false), ('poc_audit_ref_atividade()', false), ('poc_audit_mutation()', false), ('poc_keep_audit()', false)
        ) AS expected(signature, privileged)
        WHERE NOT EXISTS (
          SELECT FROM pg_catalog.pg_proc p
          WHERE p.oid = to_regprocedure('public.' || expected.signature)
            AND p.prokind = 'f' AND p.prosecdef = expected.privileged
            AND (NOT expected.privileged OR p.proconfig = ARRAY['search_path=pg_catalog, pg_temp'])
            AND (expected.signature<>'poc_audit_mutation()' OR p.proconfig=ARRAY['search_path=pg_catalog, public, pg_temp'])
        )
      ) AS valid
    `)
    if (!structure?.valid) throw new Error()
  } catch {
    throw new Error('Banco sem as estruturas e migrações exigidas pelo runtime.')
  }

  await assertOperational(client)
  const { rows: [role] } = await client.query<{ restricted: boolean }>(`
    WITH reachable AS (
      SELECT * FROM pg_catalog.pg_roles
      WHERE pg_has_role(session_user, oid, 'SET') OR pg_has_role(session_user, oid, 'USAGE')
    ), protected_owners AS (
      SELECT datdba AS owner FROM pg_catalog.pg_database WHERE datname = current_database()
      UNION SELECT nspowner FROM pg_catalog.pg_namespace WHERE nspname IN ('public', 'ospapas_private')
      UNION SELECT relowner FROM pg_catalog.pg_class
        WHERE relnamespace IN ('public'::regnamespace, 'ospapas_private'::regnamespace)
      UNION SELECT proowner FROM pg_catalog.pg_proc
        WHERE pronamespace IN ('public'::regnamespace, 'ospapas_private'::regnamespace)
    )
    SELECT pg_has_role(session_user, 'ospapas_runtime', 'USAGE') AND NOT EXISTS (
      SELECT FROM reachable r
      WHERE r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls
        OR r.rolname IN ('pg_read_all_data', 'pg_write_all_data', 'pg_read_server_files', 'pg_write_server_files',
          'pg_execute_server_program', 'pg_signal_backend', 'pg_checkpoint', 'pg_maintain', 'pg_create_subscription')
        OR has_database_privilege(r.oid, current_database(), 'CREATE, TEMP')
        OR has_schema_privilege(r.oid, 'ospapas_private', 'USAGE')
        OR has_parameter_privilege(r.oid, 'session_replication_role', 'SET')
        OR EXISTS (
          SELECT FROM unnest(ARRAY['patentes','categorias_atividades','tipos_filantropia','filantropia']) AS name
          WHERE has_table_privilege(r.oid, 'public.' || name, 'DELETE, TRUNCATE, TRIGGER')
        )
        OR EXISTS (
          SELECT FROM unnest(ARRAY['eventos_galeria','filantropia_galeria','filantropia_tipos_acao']) AS name
          WHERE has_table_privilege(r.oid, 'public.' || name, 'TRUNCATE, TRIGGER')
        )
        OR has_table_privilege(r.oid, 'public.midias_versoes', 'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER')
        OR has_any_column_privilege(r.oid, 'public.midias_versoes', 'INSERT, UPDATE')
        OR EXISTS (SELECT FROM unnest(ARRAY['midias_utilizacoes','midias_autorizacoes',
          'midias_revogacoes','midias_revogacoes_evidencias','midias_retomadas',
          'midias_objetos','midias_objetos_vinculos','midias_objetos_incidentes','midias_objetos_legados',
          'midias_arquivamentos','midias_reaproveitamentos','midias_politica_cotas','midias_cotas_unidades','midias_envios_cota']) AS name
          WHERE has_table_privilege(r.oid,'public.' || name,'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER')
            OR has_any_column_privilege(r.oid,'public.' || name,'INSERT, UPDATE'))
        OR has_column_privilege(r.oid, 'public.midias', 'versao_atual', 'INSERT, UPDATE')
        OR has_column_privilege(r.oid, 'public.midias', 'geracao_divulgacao', 'INSERT, UPDATE')
        OR has_table_privilege(r.oid, 'public.poc_audit', 'UPDATE, DELETE, TRUNCATE, TRIGGER')
        OR EXISTS (SELECT FROM pg_catalog.pg_namespace n WHERE has_schema_privilege(r.oid, n.oid, 'CREATE'))
        OR EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid AND m.admin_option)
        OR EXISTS (SELECT FROM protected_owners o WHERE pg_has_role(r.oid, o.owner, 'USAGE'))
        OR EXISTS (
          SELECT FROM unnest(ARRAY['poc_security_intents', 'poc_security_effects', 'poc_recovery_guard', 'payload_migrations']) AS name
          WHERE has_table_privilege(r.oid, 'public.' || name, 'INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER')
        )
        OR EXISTS (
          SELECT FROM unnest(ARRAY['poc_security_apply_internal(text,text)', 'poc_security_arm_mac(jsonb)',
            'poc_security_assert_key(text,text)']) AS signature
          WHERE has_function_privilege(r.oid, 'public.' || signature, 'EXECUTE')
        )
    ) AS restricted
  `)
  if (!role?.restricted) throw new Error('Use o papel de runtime com privilégios restritos.')
  try {
    await client.query('SELECT public.poc_security_apply($1, $2)', securityProof(['init', randomUUID()]))
  } catch {
    throw new Error('Chave de coordenação ausente ou incompatível.')
  }
}
