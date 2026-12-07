import * as inicial from './20261201_130207_inicial.ts'
import * as seguranca from './20261201_130208_seguranca.ts'
import * as privilegios from './20261201_130209_privilegios.ts'

import * as testemunho from './20261201_130210_testemunho.ts'
import * as tiposUnidade from './20261201_130211_tipos_unidade.ts'
import * as organizacao from './20261201_130212_organizacao.ts'
import * as autoridadeMidias from './20261201_130213_autoridade_midias.ts'
import * as pessoas from './20261201_130214_pessoas.ts'
import * as auditoriaPessoas from './20261201_130215_auditoria_pessoas.ts'
import * as atividades from './20261201_130216_atividades.ts'
import * as auditoriaAtividades from './20261202_130217_auditoria_atividades.ts'
import * as versoesMidias from './20261202_130218_versoes_midias.ts'
import * as protecaoConfirmacaoMidias from './20261202_130219_protecao_confirmacao_midias.ts'
import * as autorizacoesMidias from './20261202_130220_autorizacoes_midias.ts'
import * as retomadasMidias from './20261202_130221_retomadas_midias.ts'
import * as objetosMidias from './20261202_130222_objetos_midias.ts'
import * as integridadeMidias from './20261203_130223_integridade_midias.ts'
import * as integridadeGalerias from './20261204_130224_integridade_galerias.ts'
import * as revisaoGalerias from './20261204_130225_revisao_galerias.ts'
import * as configuracoesCotas from './20261204_130226_configuracoes_cotas.ts'
import * as serializacaoCotas from './20261204_130227_serializacao_cotas.ts'
import { migrationNames } from './manifest.ts'

export const migrations = [
  { name: migrationNames[0], ...inicial },
  { name: migrationNames[1], ...seguranca },
  { name: migrationNames[2], ...privilegios },
  { name: migrationNames[3], ...testemunho },
  { name: migrationNames[4], ...tiposUnidade },
  { name: migrationNames[5], ...organizacao },
  { name: migrationNames[6], ...autoridadeMidias },
  { name: migrationNames[7], ...pessoas },
  { name: migrationNames[8], ...auditoriaPessoas },
  { name: migrationNames[9], ...atividades },
  { name: migrationNames[10], ...auditoriaAtividades },
  { name: migrationNames[11], ...versoesMidias },
  { name: migrationNames[12], ...protecaoConfirmacaoMidias },
  { name: migrationNames[13], ...autorizacoesMidias },
  { name: migrationNames[14], ...retomadasMidias },
  { name: migrationNames[15], ...objetosMidias },
  { name: migrationNames[16], ...integridadeMidias },
  { name: migrationNames[17], ...integridadeGalerias },
  { name: migrationNames[18], ...revisaoGalerias },
  { name: migrationNames[19], ...configuracoesCotas },
  { name: migrationNames[20], ...serializacaoCotas },
]
