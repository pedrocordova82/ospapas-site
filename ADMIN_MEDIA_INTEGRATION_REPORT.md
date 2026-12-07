# Validação integrada de mídias — Etapa 04C.05.06

## Objetivo, base e ambiente

Consolidar a validação das cinco entregas de mídia, da reserva ao restauro em quarentena. A etapa verifica o recorte experimental e registra os requisitos que ainda dependem de implementação ou homologação. A base é o merge do PR #33 em `desenvolvimento` (`91a491183bd7415e2c7f07717edfb6ff6a6821a7`), com 21 migrações e 160 testes. [Especificação](ADMIN_PROJECT_SPEC.md) · [Arquitetura](ADMIN_ARCHITECTURE.md#4-mídia) · [Modelo de domínio](ADMIN_DOMAIN_MODEL.md#35-mídias-e-galerias)

Foram usados PostgreSQL 17.12 local com marca de banco descartável, Moto 5.2.6 em loopback, Node.js 24.22.3 e ambiente Linux x86-64. As suítes usaram dados sintéticos, papéis SQL separados, destinos locais distintos por execução e o standalone do build feito com o PostgreSQL inacessível pela URL do runtime. As cinco rodadas de acesso usaram bancos e destinos novos, cada qual com bootstrap próprio. [Comandos e preparação](admin/README.md#comandos-e-testes)

## Matriz de rastreabilidade

A matriz acompanha as dez decisões institucionais aprovadas. **Local** indica cobertura no recorte de DEV. **Parcial** indica que a regra tem evidência local, mas depende de trabalho adicional para o aceite integral do requisito. [Decisões aprovadas](ADMIN_DOMAIN_MODEL.md#decisões-e-entregas-da-etapa-04c05) · [Design System](ADMIN_DESIGN_SYSTEM.md#69-mídias-e-galerias)

| Decisão | Regra | Implementação e garantia | Teste e evidência | Resultado e limite |
| --- | --- | --- | --- | --- |
| 00 · Entregas com revisão individual | Roteiro da 04C.05 | Cinco entregas integradas e sexta em PR próprio, com os recortes do contrato v1 | Revisão da base, manifesto de migrações e execução das nove suítes | Local. Revisão humana da sexta entrega pendente. |
| 01 · Identidade, versões e invalidação | RF-09, RN-15, RN-20 | UUID do ativo, sequência e predecessor, geração monotônica, versões SQL imutáveis, confirmação protegida e vínculo com bytes, tamanho e VersionId | Mídia e banco. Confirmação e conciliação, rollback sem versão indevida, incidente observado permanece mesmo após retorno dos bytes | Local. A verificação depende de evidência observada e do coordenador. |
| 02 · Autorização contextual | RF-08, RF-09, RN-14, RN-15 | Utilização durável, versão, geração, finalidade, contexto, aprovação, alt e versão de pôster | Acesso, publicação e segurança. Mudança incompatível invalida direito, reordenação compatível preserva, recuperação mantém usos legítimos | Parcial. Fluxo institucional de comprovação, projeções novas e restauração editorial ainda pendentes. |
| 03 · Revogação por uso, versão e ativo | RF-09, RF-11, RF-12, RN-18 a RN-21 | Revalidação do snapshot e do CAS, diário autenticado e retomada por Geral ativo | Publicação, segurança e consistência. Usos legítimos preservados, releases atingidas excluídas do rollback e estados inconclusivos conservados | Parcial. Retirada em origem real, URLs diretas e cache exigem homologação. |
| 04 · Deduplicação e reaproveitamento protegido | RF-03, RN-05, RN-15 | Registro da identidade física por âmbito e receita, criação explícita de ativo nacional e linhagem da fotografia regional | Mídia, publicação e segurança. Ativos independentes, objeto compartilhado, propagação só nos alcances pertinentes e linhagem restaurada | Parcial. Reaproveitamento administrativo demonstrado. Projeção definitiva da Diretoria e homologação física pendentes. |
| 05 · Arquivamento e retenção | RF-09, RF-11, RN-15, RN-22 | Arquivamento reversível, retenção de versões referenciadas, backup autenticado e restauro isolado | Mídia e segurança. Vínculos atuais e retidos, mídia arquivada recuperada, proteção contra exclusão ordinária | Parcial. Política definitiva de descarte, retenção real e promoção requerem aprovação e homologação. |
| 06 · Formatos e limites | RF-09, RN-15, RNF-05 | Sharp e FFmpeg, limites experimentais, HEIC indisponível, HEVC SDR DEV desligado por padrão | Processamento e mídia. Geometria, alfa, EXIF, áudio, PTS/VFR, remux, transcodificação, faststart, Range e pôsteres | Local. Arm64, bibliotecas nativas, licenciamento e capacidade seguem para a Etapa 11. |
| 07 · Galerias contextuais e ordenáveis | RF-07, RF-08, RF-09, RN-08, RN-12 | Itens permanentes, posição manual, alt e pôster contextuais, revisão monotônica e `If-Match` | Acesso e segurança. HTTP 428/409, concorrência, reordenação, restituição em quarentena com identidade e autorização preservadas | Parcial. Interface acessível e versionamento editorial individual pendentes. |
| 08 · Configurações do Geral | RF-10, RN-03, RN-06, RNF-02 | Política em endpoints administrativos, catálogos oficiais e parâmetros técnicos somente leitura | Acesso e mídia. Políticas e catálogos dentro das permissões. Dados técnicos retornados sem credenciais | Local. Interface definitiva e edição dos campos institucionais mapeados dependem de etapa própria e autorização. |
| 09 · Cotas e orçamento | RF-09, RNF-10 | Regime compartilhado e distribuição explícita, cotas nacional e por unidade, compromisso durável e trava `502011` | Mídia, banco e segurança. Controle de revisão, corrida de capacidade, snapshots obsoletos, contagem lógica e física, backup com espera observada e restauro do compromisso | Local. Contenção, inventário externo, dimensionamento e custo realizados exigem homologação. |

[Suíte de acesso](admin/tests/access.integration.ts) · [Processamento](admin/tests/processing.test.ts) · [Mídia](admin/tests/media.integration.ts) · [Publicação](admin/tests/publication.integration.ts) · [Banco](admin/tests/database.integration.ts) · [Segurança](admin/tests/security.integration.ts) · [Consistência](admin/tests/consistency.integration.ts)

## Ciclo integrado e evidências por entrega

### 04C.05.01 · Fundação e versionamento

A suíte de mídia percorre reserva com titularidade derivada, envio de uso único, inspeção dos bytes, original privado, processamento assíncrono, derivados e miniaturas. Os testes de banco e mídia verificam versões imutáveis, ponteiro confirmado, predecessores, geração e privilégios. No fluxo de aprovação de vídeo, pôster privado, incompatível, sem alt válido ou de outro âmbito recebe recusa. O consumidor público só serve arquivos referenciados pela release elegível, com manifesto fixado e sem originais privados. No v1, novas ativações de Sedes usam a API e o worker. Agenda, Eventos, Membros e Diretoria legados usam fixtures para validar leitura, retirada, restauração elegível e revogação. Esse ensaio preserva a distinção entre prontidão técnica, aprovação editorial, autorização por uso e ativação. [Mídia](admin/tests/media.integration.ts) · [Publicação](admin/tests/publication.integration.ts)

### 04C.05.02 · Autorizações, revogações e concorrência editorial

A suíte de acesso rascunha, autoriza e muda finalidade, contexto, alt ou pôster. Repor o valor anterior e reincluir a mesma identidade deixam a autorização invalidada até revisão. Em Filantropia o Geral autoriza explicitamente cada uso, e evidências restritas e verificações dos indicadores seguem separadas dos valores. Publicação e consistência exercitam revogações cumulativas, chave compartilhada, retirada opcional quando o v1 permite, bloqueio quando o último uso legítimo é revogado, proteção das releases retidas e recusa quando a origem é conclusivamente atingida ou permanece inconclusiva. O ensaio reaproveita a publicação intermediária com referência herdada e a corrida na fronteira do CAS. Outro Geral ativo retoma o efeito pendente preservando autoria inicial, correlação, novo responsável e diário idempotente. [Acesso](admin/tests/access.integration.ts) · [Publicação](admin/tests/publication.integration.ts) · [Consistência](admin/tests/consistency.integration.ts)

### 04C.05.03 · Identidade física, reaproveitamento e retenção

SHA-256, tamanho, VersionId e receita vinculam os bytes externos às versões. A troca física incompatível observada entre preparo e confirmação mantém a versão confirmada anterior e registra um incidente durável fora da operação rejeitada. Restaurar a versão física por remoção do marcador de teste mantém o incidente. Timeout transitório fica distinto de corrupção comprovada. Envios simultâneos deduplicam no mesmo âmbito e só compartilham receitas compatíveis. A conciliação legada exige evidência verificável. [Mídia](admin/tests/media.integration.ts)

A ação explícita do Geral cria um ativo nacional a partir da versão de uma fotografia regional de membro fictício. O ensaio confirma UUID, versão, alt e aprovação independentes, original compartilhado, iniciativa restrita, isolamento e efeito nulo de alterações editoriais regionais sobre a referência da Diretoria. Cada ativo consome sua cota lógica, e o objeto físico tem contagem única. A disputa com redistribuição respeita cota nacional e capacidade global. Revogar por versão ou ativo impede o reaproveitamento e atinge os descendentes, preservando ativos independentes que compartilham bytes. A revogação limitada ao contexto regional preserva a cópia nacional. O restauro confirma a linhagem, as versões, o vínculo compartilhado e o arquivamento. **RF-03 segue parcial** pelas dependências de projeção pública e da experiência definitiva da Diretoria. [Mídia](admin/tests/media.integration.ts) · [Publicação](admin/tests/publication.integration.ts) · [Segurança](admin/tests/security.integration.ts)

### 04C.05.04 · Processamento e galerias

O ensaio usa as suítes existentes para JPEG, PNG e WebP estático, preservando orientação, transparência, proporção e saída sRGB sem EXIF. Entradas truncadas, acima dos limites ou incompatíveis são recusadas. Para vídeo, as fixtures cobrem MP4 e MOV, remux, transcodificação H.264/AAC, orientação, SAR/DAR, PTS, VFR, áudio e alinhamento temporal, faststart, requisições Range e pôsteres. São mantidas as tolerâncias documentadas. HEIC continua bloqueado e o HEVC SDR só funciona no recorte DEV em que é explicitamente autorizado. Na execução geral, o MOV sintético de 8.908.845 bytes gerou um MP4 de 2.719.866 bytes. O worker mediu 6.220 ms, 11.691.510 bytes temporários e pico amostrado de RSS de 453.520 KiB no FFmpeg. São amostras locais, sem extrapolação para AWS Lambda Arm64. [Processamento](admin/tests/processing.test.ts) · [Mídia](admin/tests/media.integration.ts) · [Medições e tolerâncias](admin/README.md#processamento-e-galerias-na-etapa-04c0504)

Eventos e Filantropia combinam foto e vídeo, com ordem manual, pôster e alt próprios do item. A revisão rejeita ausência de `If-Match` com 428 e revisão obsoleta com 409, inclusive sob concorrência e por mudança indireta de contexto. A edição apenas textual mantém a galeria. IDs duplicados ou transplantados são recusados. As referências históricas sobrevivem ao arquivamento. O ensaio complementar leva uma galeria mista com autorizações vigentes a uma recuperação real em quarentena. [Acesso](admin/tests/access.integration.ts) · [Segurança](admin/tests/security.integration.ts)

### 04C.05.05 · Configurações, cotas e capacidade

O ensaio comprova catálogos e política do Geral, as leituras regionais isoladas, parâmetros sanitizados, reservas, cancelamento, cota zero ou ausente, recusa de redução incompatível e redistribuição atômica. No regime compartilhado, dois âmbitos distintos ocuparam 256 MiB cada, e a tentativa de reservar mais um byte em um terceiro âmbito foi recusada pelo teto global. Reserva e original contam uma vez por ativo. O inventário físico tem contagem própria, e a escrita inconclusiva torna a medição incompleta. Uma unidade desativada mantém seus bytes comprometidos. Os testes de configuração verificam os limiares de 70%, 85%, 95% e 100%, e o backend recusa arquivo acima do saldo mesmo abaixo de 100%. A disponibilidade global limita cada âmbito, com os tetos experimentais de 256 MiB por âmbito e 512 MiB no total. [Configuração](admin/tests/config.test.ts) · [Mídia](admin/tests/media.integration.ts) · [Política e indicadores](admin/README.md#política-consultas-e-reservas)

As conexões independentes de runtime verificam a espera pela trava `502011`. A reserva pode atingir seu prazo original com transação ainda aberta. A segunda transação reavalia o compromisso após a espera e recusa redução ou nova reserva incompatível. A confirmação tardia é recusada e o rollback preserva a política anterior. A abertura e a baixa do compromisso invalidam snapshots fixos antigos com `40001`, sem incrementar a revisão pública. No fluxo de envio, a reserva durável é confirmada antes da transferência, e o vínculo protegido adquire a trava depois que os bytes foram transferidos e verificados. No reaproveitamento, a conferência física antecede a cobrança do novo ativo. A duração das esperas sob carga real continua pendente. [Testes SQL](admin/tests/database.integration.ts) · [Envio](admin/src/media/endpoints.ts) · [Vínculo físico](admin/src/media/objects.ts)

## Concorrência entre módulos

| Conflito exercitado | Invariante observada | Fonte |
| --- | --- | --- |
| Reserva, prorrogação e redução de cota | O segundo escritor aguarda e reavalia a capacidade por âmbito e global, com rollback ou recusa preservando o resultado válido | [Banco](admin/tests/database.integration.ts) |
| Reaproveitamento e alteração da distribuição | O novo ativo ou a redução incompatível vence com consumo e política coerentes | [Mídia](admin/tests/media.integration.ts) |
| Processamento ou publicação pendente e perda de autoridade | Confirmação incompatível e novas ativações são recusadas. A desativação de unidade preserva registros e revoga acesso | [Mídia](admin/tests/media.integration.ts) · [Segurança](admin/tests/security.integration.ts) · [Publicação](admin/tests/publication.integration.ts) |
| Confirmação e identidade física | O incidente comprovado conserva a versão anterior e atinge os vínculos compartilhados pertinentes | [Mídia](admin/tests/media.integration.ts) |
| Revogação e publicação com referências herdadas | A autorização é revalidada na fronteira do CAS. A release segura e os usos legítimos são preservados | [Publicação](admin/tests/publication.integration.ts) |
| Edição concorrente de galerias | Revisão e identidades preservam o vencedor, com recusa da escrita obsoleta | [Acesso](admin/tests/access.integration.ts) |
| Backup e compromisso de capacidade pendente | O backup aguarda em PostgreSQL pela trava real. A captura ocorre após o commit, e o restauro confirma a tentativa e seus bytes reservados | [Segurança](admin/tests/security.integration.ts) |

A amostra cobre os caminhos exercitados. Carga distribuída, latência real e outras ordens de aquisição ainda exigem homologação.

## Backup, recuperação e privilégios

O teste combina mídia nacional e regional, foto e vídeo, versões confirmadas, objeto físico compartilhado, linhagem, galeria com autorizações, ativo arquivado, incidentes, releases v1, distribuição de cota, reserva vigente e compromisso inconclusivo. O bloqueio durante a captura é observado em `pg_locks` e `pg_blocking_pids` com uma transação de runtime independente. A segunda captura reutiliza blobs. A leitura autenticada do dump comprova que o incidente anterior à captura estava no backup. O incidente posterior só aparece após a recuperação com a evidência da origem. O restauro confirma bytes SHA-256 pela versão física no destino, mantém o inventário e a revisão de cotas, reaplica quatro revogações posteriores e preserva trilha e correlação da retomada. As sessões não são restauradas, pedidos ficam retidos em quarentena e a fronteira SQL recusa nova operação incompatível. A release na origem permanece ativa. [Segurança](admin/tests/security.integration.ts) · [Protocolo de consistência](ADMIN_POC_CONSISTENCY_FINAL_REPORT.md)

As suítes distinguem migração, runtime e recuperação, protegem estruturas imutáveis, provas ligadas à transação, guardas e isolamento regional. O inventário e as respostas públicas são restritos aos campos do contrato. Evidências, chaves privadas, segredos e originais permanecem fora da projeção. Alteração e exclusão ordinárias da trilha SQL são recusadas. A credencial SQL de runtime comprometida ainda pode inserir registros novos, o que limita a autenticidade atribuída à auditoria. A evidência externa continua sob responsabilidade do coordenador. Em implantação das migrações que introduzem compromissos duráveis, escritores da versão anterior devem ser pausados antes da migração. O ensaio não promove a restauração. [Banco](admin/tests/database.integration.ts) · [Publicação](admin/tests/publication.integration.ts) · [Segurança](ADMIN_POC_SECURITY_REPORT.md)

## Reavaliação obrigatória do HTTP 503

O teste **A última conta Geral fica protegida em alterações sequenciais e concorrentes** dispara duas desativações simultâneas via API local do Payload e compara o status da exceção. As verificações sequenciais usam HTTP. No histórico do PR #31, uma desativação foi efetivada e uma conta Geral permaneceu ativa. A segunda operação retornou 503 quando se esperava 409. O registro histórico não identifica a exceção subjacente nem estabelece se houve disputa, timeout, indisponibilidade ou recusa conservadora do coordenador. A asserção de 409 foi preservada. A etapa acrescentou diagnóstico sanitizado antes da limpeza e verificações de auditoria e intenções diretamente em PostgreSQL. [Teste](admin/tests/access.integration.ts#L752) · [Protocolo](admin/src/security/coordination.ts)

| Rodada | Aprovados | Reprovados | Não executados | Teste da última Geral | Recusa | Gerais ativas | Auditoria e coordenação | Intermitências |
| --- | ---: | ---: | ---: | --- | ---: | ---: | --- | --- |
| 1 | 28 | 0 | 0 | Aprovado | 409 | 1 | 1 desativação auditada, 1 intenção concluída, 0 pendentes | Nenhuma observada |
| 2 | 28 | 0 | 0 | Aprovado | 409 | 1 | 1 desativação auditada, 1 intenção concluída, 0 pendentes | Nenhuma observada |
| 3 | 28 | 0 | 0 | Aprovado | 409 | 1 | 1 desativação auditada, 1 intenção concluída, 0 pendentes | Nenhuma observada |
| 4 | 28 | 0 | 0 | Aprovado | 409 | 1 | 1 desativação auditada, 1 intenção concluída, 0 pendentes | Nenhuma observada |
| 5 | 28 | 0 | 0 | Aprovado | 409 | 1 | 1 desativação auditada, 1 intenção concluída, 0 pendentes | Nenhuma observada |

O HTTP 503 não foi reproduzido nas cinco rodadas. O histórico continua sem causa confirmada. Na execução geral, o PostgreSQL registrou falha de serialização no bloqueio das contas Gerais e a aplicação devolveu 409 conforme o tratamento já existente. Essa observação explica o conflito daquela execução, sem atribuir causa ao 503 histórico. As cinco rodadas são observações finitas. A proteção efetiva ficou demonstrada pelo estado persistido e pela auditoria, além do código de recusa.

## Resultado das nove suítes e correções

| Suíte | Aprovados | Reprovados | Não executados |
| --- | ---: | ---: | ---: |
| Configuração | 10 | 0 | 0 |
| Precisão temporal | 3 | 0 | 0 |
| Processamento | 6 | 0 | 0 |
| Banco de dados | 30 | 0 | 0 |
| Acesso | 28 | 0 | 0 |
| Mídia | 29 | 0 | 0 |
| Publicação | 32 | 0 | 0 |
| Segurança | 13 | 0 | 0 |
| Consistência | 9 | 0 | 0 |
| **Total** | **160** | **0** | **0** |

Typecheck, lint, build com banco indisponível e `git diff --check` passaram. Foram mantidos os 160 registros da base. Os cenários adicionais foram incorporados a testes existentes de banco, acesso e segurança. As cinco rodadas de acesso e a execução dirigida de cotas são verificações complementares, fora do total acima.

A primeira execução de segurança registrou 12 aprovados e 1 reprovado. A asserção herdada esperava `consistente`, mas a fixture ampliada inclui uma escrita inconclusiva e o restauro devolveu `revisao_obrigatoria`, conforme o protocolo. A asserção agora exige exatamente esse estado e verifica separadamente os limites, a política, a revisão e a tentativa recuperada. A suíte foi reexecutada em ambiente descartável novo e aprovou os 13 testes. O backup e o restauro finais verificaram 26 objetos, e o restauro aplicou quatro revogações posteriores. O ensaio dirigido da recusa pelo teto global passou com 5 registros, incluídos os cenários de serialização já existentes. O runtime preserva a implementação da base. [Testes de recuperação](admin/tests/security.integration.ts) · [Testes de cotas](admin/tests/database.integration.ts)

## Pendências, riscos e parecer técnico

- A **04C.06** deve integrar todo o domínio e tratar versionamento editorial individual de Eventos e Filantropia, restauração editorial e preservação de referências e autorizações por revisão. Manter RF-11 e RF-12 dependentes desses fluxos e da evolução coordenada do contrato público.
- Nas **etapas funcionais**, concluir autenticação e controles pendentes, UI administrativa, upload, biblioteca de mídias, galerias acessíveis, Configurações Globais e indicadores. A edição institucional aguarda autorização específica. RF-03, RF-08 e RF-09 conservam as dependências de projeção, fluxos editoriais e homologação.
- A **Etapa 11** deve validar Neon e AWS reais, Arm64 e bibliotecas nativas, licenças e suporte HEIC/HEVC, IAM, versionamento e proteção física, retenção e descarte, origem, URLs, cache, contenção, desempenho, custos realizados, recuperação e critérios de promoção. Validar a política definitiva de descarte e os controles de autenticidade da auditoria. A observação local de incidentes depende de evidências preservadas no histórico físico. Alterações externas nunca observadas podem escapar se credenciais privilegiadas puderem apagar esse histórico. Comprometimento do armazenamento ou do coordenador excede as garantias do ensaio.

**Custo incremental previsto R$ 0,00.** Os ensaios foram locais. O teto total aprovado continua em R$ 50,00 mensais. Cotas em bytes e orçamento são controles distintos. [Estimativa](ADMIN_COST_ESTIMATE.md) · [Design System e níveis de uso](ADMIN_DESIGN_SYSTEM.md#8-armazenamento-e-custo)

**Parecer técnico.** A matriz sustenta a conclusão da validação experimental da 04C.05, sujeita à revisão humana. O recorte local demonstrou o fluxo protegido da reserva ao restauro, os efeitos de revogação em usos pertinentes, o reaproveitamento da fotografia regional pela Diretoria, as invariantes de capacidade sob disputa e a preservação das referências na recuperação. A conclusão local conserva os bloqueadores de produção e as dependências da 04C.06 e da Etapa 11.
