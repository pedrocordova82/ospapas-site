# Modelo de domínio do Portal Administrativo do MC Os Papas

**Etapas 04C.01 a 04C.03 — Contrato, inventário, organização, membros e Diretoria Nacional.** Este documento relaciona as regras aprovadas ao modelo lógico, aponta lacunas da base integrada na Etapa 04B e delimita decisões para as próximas entregas. A especificação rege o comportamento. A arquitetura rege os limites técnicos e a segurança. O Design System orienta a experiência e identifica propostas pendentes. Código e site são evidências da implementação e do acervo. [Especificação](ADMIN_PROJECT_SPEC.md) · [Arquitetura](ADMIN_ARCHITECTURE.md) · [Design System](ADMIN_DESIGN_SYSTEM.md) · [Instruções](AGENTS.md)

## 1. Inventário da base 8ca9111 com a evolução da Etapa 04C.02

| Estrutura | Natureza e estado atual | Evidência e lacuna principal |
| --- | --- | --- |
| Usuários administrativos | Entidade de autoridade. **Parcial**. | `users` tem e-mail, perfil, vínculo, ativo e sessão. A Etapa 04C.02 acrescenta nome, autoria da criação e último acesso, com lacunas legadas preservadas. Fluxos definitivos permanecem na Etapa 05. [Coleções](admin/src/access/collections.ts) |
| Sedes e Regionais | Entidade organizacional. **Parcial**. | `regionais` preserva identidade e vínculo de capa. A Etapa 04C.02 acrescenta os quatro tipos, página própria independente e referências textuais de representantes. A projeção pública de unidades sem página própria continua condicionada à evolução do contrato. [Coleções](admin/src/access/collections.ts) |
| Membros | Entidade de negócio regional. **Parcial**. | `membros` tem `titulo`, `patente`, vínculo e situação. A Etapa 04C.03 acrescenta cargo separado, fotografia, ordem e relacionamento com o catálogo. O texto anterior permanece em `patenteLegada`. [Coleções](admin/src/access/collections.ts) |
| Diretoria Nacional | Entidade de negócio nacional. **Parcial**. | `diretoria` tem `nomePublico`, vínculo opcional com membro, situação e foto por mídia. A Etapa 04C.03 acrescenta cargo, patente opcional, unidade de origem, ordem e reaproveitamento explícito com dados independentes. [Coleções](admin/src/access/collections.ts) |
| Agenda | Entidade de negócio com versões. **Parcial**. | `agenda` preserva versões e inclui categoria, situação de negócio, organizador e precisão temporal. A projeção definitiva aguarda evolução do contrato público. [Coleções](admin/src/access/collections.ts) |
| Eventos | Entidade de negócio. **Parcial**. | `eventos` inclui categoria, descrição, data com precisão civil, capa, galeria ordenada e vínculo opcional único. Preserva o vídeo legado e aguarda evolução do contrato público. [Coleções](admin/src/access/collections.ts) |
| Filantropia | Entidade de negócio sob gestão nacional. **Parcial**. | `filantropia` guarda ações recentes e históricas, valida indicadores e exige autorização por uso de mídia. Faltam retenção e revogação por uso na 04C.05 e evolução do contrato público. [Coleções](admin/src/access/collections.ts) |
| Mídias | Entidade de negócio com processamento operacional. **Parcial**. | `midias` cobre propriedade, tratamento, derivados, aprovação e pôster. Faltam vínculos contextualizados e cobertura completa de uso e retenção. [Coleção](admin/src/media/collection.ts) |
| Galerias | Composição ordenada de relações. **Parcial**. | Eventos e Filantropia compartilham relações com identidade estável, ordem manual e autorização por item. Interface definitiva e evolução da projeção pública permanecem pendentes. [Mídias e galerias](#35-mídias-e-galerias) |
| Publicações | Coleção operacional e artefatos públicos. **Parcial**. | `publicacoes` registra fila e intenção. O contrato JSON v1 tem cinco seções e cobre um subconjunto de campos. Falta evoluir contrato e consumo institucional. [Fila](admin/src/publication/queue.ts) · [Contrato v1](admin/src/publication/contract.ts) |
| Auditoria e histórico | Auditoria **existente** com escopo e proteção SQL no recorte atual. Histórico editorial **parcial**. | `poc_audit` é trilha aditiva. `_agenda_v` guarda versões da Agenda. As demais versões de conteúdo e a retenção definitiva exigem definição. [Migrações](admin/src/migrations) · [Coleções](admin/src/access/collections.ts) |
| Configurações Globais e catálogos | Conjunto transversal. **Parcial**. | Patentes, categorias de atividades e tipos de Filantropia têm catálogos persistidos. A política operacional de cotas é persistida e exclusiva do Geral. A edição de dados institucionais aguarda autorização específica. Opções de tipo da unidade, mídia e estados operacionais estão em código. [Configuração Payload](admin/src/payload.config.ts) · [Design System, 6.13](ADMIN_DESIGN_SYSTEM.md#613-minha-conta-e-configurações-globais) |
| Intenções, efeitos, testemunhos e quarentena | Estruturas operacionais de segurança **existentes** na fundação local. | A barreira, a autorização vinculada à transação e as evidências externas fazem parte do protocolo existente. A homologação permanece pendente. [Coordenação](admin/src/security/coordination.ts) · [Migrações e privilégios](admin/README.md#migrações-e-privilégios) |

Minha Sede é a edição restrita de uma unidade. Painel e Central de Publicação consultam registros autorizados e seus estados. Minha Conta usa a conta administrativa. Um catálogo independente só se justifica quando houver identidade, ciclo de vida e referências próprias. [RF-02, RF-04, RF-10 e RF-12](ADMIN_PROJECT_SPEC.md) · [Design System](ADMIN_DESIGN_SYSTEM.md)

## 2. Identidade, relacionamentos e estados

As cardinalidades abaixo descrevem o domínio. As representações propostas estão identificadas no dicionário. Organização não implica uma hierarquia de subordinação entre unidades. O tipo de unidade e a existência de página própria são conceitos distintos. Uma Subsede Representativa sem rota continua identificável. [Modelo conceitual e RF-04](ADMIN_PROJECT_SPEC.md)

```mermaid
erDiagram
    UNIDADE o|--o{ CONTA : atribuicao_condicional
    UNIDADE ||--o{ MEMBRO : titularidade
    UNIDADE o|--o{ DIRETOR : vinculo_institucional
    MEMBRO o|--o{ DIRETOR : fonte_opcional
    UNIDADE o|--o{ COMPROMISSO : escopo
    UNIDADE o|--o{ EVENTO : escopo
    UNIDADE o|--o{ ACAO_FILANTROPICA : responsabilidade
    COMPROMISSO o|--o| EVENTO : origem_opcional
    UNIDADE o|--o{ MIDIA : titularidade
    CONTA o|--o{ AUDITORIA : autoria_ou_sistema
    UNIDADE o|--o{ AUDITORIA : contexto
```

- Uma conta Regional tem **exatamente uma unidade**. Cada unidade pode ter zero ou várias contas. Representar conta Geral com zero vínculo de atribuição. O vínculo com membro é independente. Sede Nacional, Regional e Subsede admitem lotação administrativa. Subsede Representativa é administrada exclusivamente pelo Geral, independentemente da existência de página própria.
- Membro tem exatamente uma titularidade regional. Transferência pelo Geral mantém identidade, autoria e histórico e revalida acessos e operações pendentes. Usar a trilha e as versões para representar o histórico antes de considerar uma coleção de movimentações.
- A Diretoria tem escopo nacional. Unidade e membro são vínculos de referência opcionais. Reaproveitar dados e mídia por revisão autorizada e congelar o material publicado. Edição, transferência ou desativação regional e substituição ordinária de mídia preservam a publicação nacional até ação do Geral. Revogação de segurança prevalece quando aplicável.
- Agenda e Eventos têm zero vínculo quando nacionais e uma unidade quando regionais. Evento pode apontar para um compromisso. Um compromisso tem no máximo um evento direto no mesmo âmbito. O vínculo preserva o escopo nos dois sentidos. Reaproveitar dados durante uma ação explícita, sem sincronização implícita ou duplicação entre vistas. Filantropia usa unidade opcional apenas para responsabilidade. Sua gestão permanece com o Geral. [RN-02 a RN-07, RN-10, RN-12 e RN-18](ADMIN_PROJECT_SPEC.md)

```mermaid
erDiagram
    CONTEXTO ||--o{ GALERIA : compoe
    GALERIA ||--o{ ITEM_GALERIA : ordena
    MIDIA ||--o{ ITEM_GALERIA : reutiliza
    MIDIA o|--o{ VIDEO : e_poster_personalizado
    CONTEUDO ||--o{ VERSAO : revisoes
    PUBLICACAO ||--o{ SELECAO : registra
    VERSAO ||--o{ SELECAO : revisao_alvo
    PUBLICACAO ||--o| RELEASE : resultado
```

`CONTEXTO`, `VIDEO`, `CONTEUDO` e `SELECAO` representam papéis ou componentes lógicos, com `VIDEO` como subtipo de mídia. Uma galeria pertence a um contexto autorizado. Cada item referencia uma única mídia, reutilizável em outras galerias permitidas. Uma operação editorial seleciona uma ou mais revisões. Rollback de release e revogação usam alvos próprios e podem ter zero seleções. Uma tentativa ainda pode ter zero releases bem-sucedidas. [RF-09 e RF-12](ADMIN_PROJECT_SPEC.md) · [Publicação e segurança](ADMIN_ARCHITECTURE.md)

| Dimensão | Contrato |
| --- | --- |
| Identidade | Preservar IDs internos quando apropriado. Slug, âncora e ID público são independentes de nome, data e posição. A PoC projeta identificadores derivados de chave privada. A continuidade desses IDs numa migração precisa ser planejada. Preservar identidade de membro em transferências, e chaves do acervo em versões e referências. |
| Ordenação | Ordem manual em seu contexto para unidades, membros, Diretoria e itens de galeria. Proposta de inteiro com desempate estável por identificador. Ao importar, partir da ordem do acervo. Reordenação por operação autorizada, auditada e acessível. |
| Estado de negócio | `ativo` de conta, unidade, membro e diretor. Situação de Agenda segue seu vocabulário aprovado. Desativar uma unidade preserva dados e situação individual de cada conta, invalida sessões regionais e revalida operações pendentes. Reativar exige novo login para contas autorizadas. |
| Estado editorial | Rascunho, versão publicada e retirada são conceitos diferentes da situação de negócio. Prévia é uma leitura privada da revisão. Restaurar cria novo rascunho sob a autorização vigente. A publicação exige decisão explícita e validação no backend. |
| Estado operacional | Trabalho persistido, revisão alvo, execução, falha, verificação e quarentena ficam separados do conteúdo. Nem uma falha nem um resultado incerto alteram automaticamente o estado editorial. Preservar a última release segura e revalidar pedido e operador antes de nova tentativa ou ativação. |
| Vínculos e exposição | Payload `relationship` ou grupo para cardinalidades simples, composição ordenada para mídia. Derivar titularidade no servidor e validar operação, registro, campo, escopo e efeitos indiretos em leitura, escrita, versões e publicação. A projeção usa lista explícita de campos e derivados autorizados, com artefatos estáticos independentes do admin. |

[RN-03 a RN-10, RN-15 e RN-18 a RN-22](ADMIN_PROJECT_SPEC.md) · [Projeção existente](admin/src/publication/projection.ts) · [Arquitetura](ADMIN_ARCHITECTURE.md)

## 3. Dicionário lógico

**Legenda.** `C` obrigatório para cadastro completo. `P` obrigatório para publicação. `Cond.` obrigatório na condição indicada. `O` opcional. `S` gerado ou controlado pelo servidor. Rascunhos podem guardar pendências onde previsto. **Pub** significa elegível para projeção após aprovação. **Adm** indica acesso administrativo autorizado. **Rest** limita o acesso ao servidor ou aos perfis e operações expressamente autorizados. Um asterisco após o identificador marca proposta técnica. Sem padrão aprovado ou observado, o campo permanece sem valor até preenchimento. Campos relacionados agrupados seguem o mesmo nível de acesso, salvo indicação. [Requisitos](ADMIN_PROJECT_SPEC.md) · [Coleções](admin/src/access/collections.ts)

Campos transversais. `id` é chave interna gerada, única e estável, com inteiros nas coleções atuais e UUID em estruturas operacionais selecionadas. `createdAt` e `updatedAt` são instantes técnicos do servidor. São administrativos por padrão. `slug` ou `ancoraPublica`* preservam identificadores externos já publicados para entidades com rota ou âncora. `versao`* identifica revisão editorial para prévia, publicação explícita e proteção contra sobrescrita. Relações apontam para registros existentes e autorizados, com preservação de históricos e referências retidas. [Modelo conceitual](ADMIN_PROJECT_SPEC.md) · [Migração inicial](admin/src/migrations/20261201_130207_inicial.ts)

### 3.1. Usuários administrativos e sessão

Titularidade deriva da conta ativa e da unidade atribuída. Somente o Geral autorizado provisiona e altera autoridades. O titular gerencia sua própria senha e sessões sob política da Etapa 05.

| Campo | ID e tipo lógico | Obrigação, padrão e restrições | Classe e fonte |
| --- | --- | --- | --- |
| Nome de exibição e e-mail | `nome` texto, `email` e-mail | C para os dois campos, com e-mail único. Normalização e confirmação de troca na Etapa 05. | Adm · RF-01, RF-10, RN-01 |
| Perfil e unidade atribuída | `perfil` enum, `regional` relação | C para perfil `geral` ou `regional`, sem padrão de permissão aprovado. Unidade Cond. para Regional, exatamente uma. | Rest · RF-10, RN-02 |
| Situação da conta | `ativo` booleano | C. Padrão experimental `true`. Desativação revoga sessões. Preservar o último Geral ativo sob concorrência. | Adm · RN-07, RN-16 |
| Datas e autoria de conta | `createdAt`, `criadoPor` relação com conta, `ultimoAcessoEm` instante | S. Registrar criador no fluxo normal. Registrar último acesso pelo servidor após autenticação bem-sucedida. Dados desconhecidos de contas anteriores e a autoria do bootstrap ficam em branco. | Rest · RF-10, CA-RF-10.1 |
| Credencial, sessão e recuperação | `password` entrada, hash e salt do Payload, `users_sessions` vínculo interno, expiração e dados de recuperação | S. Sessões de uma só conta e segredos excluídos de logs, auditoria, backup de sessões e projeções. MFA, convite e política de recuperação são da Etapa 05. | Rest · RF-01, RN-07, RN-17, RNF-02 |

### 3.2. Sedes, Regionais e representações

O Geral controla identidade, classificação e ciclo de vida. Em Minha Sede o Regional edita apenas **Sobre a Sede, número do WhatsApp, Instagram, endereço, link da localização e imagem de capa**. A configuração do alt integra o uso da capa e respeita a titularidade da mídia. Rascunho pode ficar incompleto. [RF-04, RN-04 e CA-RF-04.2](ADMIN_PROJECT_SPEC.md) · [Minha Sede](ADMIN_DESIGN_SYSTEM.md#64-minha-sede)

| Campo | ID e tipo lógico | Obrigação, padrão e restrições | Classe e fonte |
| --- | --- | --- | --- |
| Nome e tipo | `nome` texto, `tipo` vocabulário | C no cadastro de unidade. Preservar Sede Nacional, Regional, Subsede e Subsede Representativa. Usar `sede`, `regional`, `subsede` e `subsede_representativa`. Uma única `sede`, inclusive entre unidades inativas. | Pub · RF-04, RN-04 |
| Identidade de apresentação | `slug` texto, `paginaPropria` booleano, `referenciaHistorica` texto | Slug C e único na base atual, com preservação dos existentes. O Geral pode alterar página própria independentemente do tipo. Inicialmente, somente Subsede Representativa começa sem página própria. A configuração não cria nem exclui rotas. Para representação sem rota, preservar ID histórico e identidade própria. Nome e tipo mudam sob autorização sem troca implícita de URL. | Pub na rota ou chave pública, Adm para origem · RN-11, RN-21 |
| Cidade, estado e representantes | `cidade`, `estado` textos, `representantes` composição ordenada | Cidade, estado e pelo menos um representante são P para Subsede Representativa sem página. A composição ordenada aceita vínculo a membro da mesma unidade ou referência histórica textual. A chave estrangeira composta protege a lotação nos dois sentidos. Um vínculo inativo permanece no histórico e impede nova publicação até regularização. Resolver os vínculos antes da transferência. A representação não atribui permissões administrativas. | Pub · RF-04 e Design System 6.3 |
| Descrição | `sobre` texto | P com página própria, dispensada para representação sem página. | Pub · RF-04, RN-18 |
| Contatos, endereço e localização | `whatsapp`, `instagram`, `endereco`, `localizacao` textos e URL | O conforme a origem. Validar número, contato e URL. Gerar link de WhatsApp a partir do número. Contato temporário do acervo exige revisão antes de ser importado como oficial. | Pub · RN-04, RN-11 |
| Coordenadas | `latitude`, `longitude` decimais | Cond. em par para posição de mapa. Preservar valor existente até atualização validada. Nenhum valor inferido. | Pub · RN-21, Design System 6.3 |
| Capa e alt do uso | `capaMidia` relação, `altNoUso` texto | P se página própria. Alternativa descritiva e não vazia. Dispensada a capa sem página própria. A referência fictícia `capa` em texto fica para reconciliação. | Pub apenas derivados e alt · RF-04, RF-09, RN-15 |
| Ordem e situação | `ordem` inteiro, `ativo` booleano | S no controle de acesso e C para a situação. Padrões experimentais `0` e `true`. Reativação preserva registros e exige novo login das contas elegíveis. | Adm, ordem refletida na projeção · RN-04, RN-07, RN-08 |

### 3.3. Membros e Diretoria Nacional

Geral e Regional gerenciam membros conforme escopo. Transferência é exclusiva do Geral. Diretoria, inclusive seus vínculos, é gerida exclusivamente pelo Geral. Foto e alt são requisitos de publicação nos dois casos. [RF-03, RF-05 e RF-09](ADMIN_PROJECT_SPEC.md)

| Entidade e campo | ID e tipo lógico | Obrigação, padrão e restrições | Classe e fonte |
| --- | --- | --- | --- |
| Membro. Nome de exibição | `titulo` texto | C. Nome de exibição ou apelido. Proposta de manter `titulo` no Payload com rótulo específico. | Pub · RF-05 |
| Membro. Patente e cargo | `patente` relação com `patentes`, `cargo` texto | Patente C, cargo ou função O. Sem hierarquia presumida. | Pub · RF-05, RN-09 |
| Membro. Unidade, ordem e situação | `regional` relação, `ordem` inteiro, `ativo` booleano | C para os três campos. Uma unidade. Padrão observado apenas em `ativo=true`. Mudança regional explícita e auditada. Ordem manual acessível. | Adm, unidade e ordem conforme projeção · RN-07 a RN-10 |
| Membro. Fotografia | `fotoMidia` relação, `altNoUso` texto | P. Validar âmbito, aprovação e alt. O cadastro dispensa CPF, RG e endereço residencial. | Pub só derivado e alt · RF-05, RN-14, RN-15 |
| Diretor. Nome e cargo | `nomePublico`, `cargo` textos | C em ambos. Cargo admite repetição. | Pub · RF-03, RN-09 |
| Diretor. Patente, unidade e membro referenciado | `patente`, `regional` e `membro` relações | O, no máximo um de cada. A unidade declarada não muda a titularidade nacional. Reaproveitamento controlado preserva a revisão nacional publicada. | Pub para patente e unidade aprovada, Adm para vínculo a membro · RF-03, RN-05 |
| Diretor. Ordem, situação e fotografia | `ordem` inteiro, `ativo` booleano, `capaMidia` relação | Ordem e situação C. Rascunho aceita ausência de foto ou foto nacional pronta e acessível com aprovação e alt pendentes. Publicação exige aprovação e alt válido. `ativo=true` na PoC. Inativação reversível preserva cadastro do membro vinculado. | Pub para foto, alt e ordem projetada, Adm para situação · RF-03, RN-07 a RN-09, RN-15 |

Na Etapa 04C.03, as oito decisões aprovadas se aplicam ao catálogo dinâmico sem autoridade por patente, a cargos e funções textuais e repetíveis, ao membro com uma unidade e identidade estável, à Diretoria com cadastro independente, à autonomia nacional, à transferência auditada pelo Geral, aos representantes da mesma unidade ou textuais e ao contrato mínimo de fotografia.

O Geral pode reaproveitar dados por ação explícita. A Diretoria registra a origem em `reaproveitadoDe` e conserva nome, cargo, patente de referência, unidade de origem e fotografia escolhida em campos próprios. Alterações regionais jamais reescrevem o cadastro nacional. A Etapa 04C.03 permite selecionar em rascunho uma fotografia nacional pronta e autorizada. A 04C.05.03 permite reaproveitar a fotografia regional mediante uma versão nacional protegida, com linhagem registrada até a versão regional e alt nacional administrado separadamente. O RF-03 permanece parcialmente implementado. Uma transferência exige desvincular ou substituir a foto incompatível e resolver os vínculos de representação. O histórico preserva referências anteriores. [RF-03, RF-05, RN-05, RN-10 e RN-15](ADMIN_PROJECT_SPEC.md)

A referência mínima de fotografia identifica a mídia do tipo imagem e seu âmbito. Exige acesso de uso, prontidão e derivado íntegro identificado pela chave interna da tentativa e pelo digest de origem. Para publicar, exige aprovação vigente e alt padrão válido, usando alt contextual válido quando informado. A autorização de uso não concede gestão da mídia. Releases retidas e revogações globais permanecem sujeitas ao protocolo e à verificação dos derivados por hash; originais e caminhos privados não entram no contrato público. O v1 continua legível e restaurável segundo as regras existentes. A publicação definitiva de membros e diretores é bloqueada até o produtor e o consumidor comportarem os campos obrigatórios. [Mídia e segurança](ADMIN_ARCHITECTURE.md)

### 3.4. Datas de Agenda, Eventos e Filantropia

Na Etapa 04C.04, `periodo` armazena `inicio` e `fim` como limites civis independentes. Cada limite explicita sua precisão pelos componentes informados, `ano`, `mes` e `dia`. A validação usa o calendário gregoriano e recusa um fim comprovadamente anterior ao início. A comparação por mês admite sobreposição possível quando só o ano é conhecido. A ordenação usa o limite de início ou a previsão e pode usar o ID estável como desempate. O horário opcional da Agenda usa `HH:mm` em hora civil. `periodo.indefinido` expressa data a definir exclusivamente na Agenda, com `previsao` opcional de ano ou mês e ano. Datas desconhecidas e lacunas legadas permanecem sem valor. [RN-13, CA-RF-06.3, CA-RF-07.2 e CA-RF-08.2](ADMIN_PROJECT_SPEC.md)

| Entidade e campo | ID e tipo lógico | Obrigação, padrão e restrições | Classe e fonte |
| --- | --- | --- | --- |
| Agenda. Identificação | `titulo`, `organizador` texto, `categoria` relação | P. Categoria compartilhada. Organizador não concede autoridade. Rascunho pode ficar incompleto. | Pub · RF-06 |
| Agenda. Situação, âmbito e tempo | `situacao` vocabulário, `regional` relação, `periodo` precisão civil, `horario` texto | P situação e período, inclusive data a definir. Unidade Cond. se regional. Fim e horário O. Situação explícita e independente do ciclo editorial. Cancelado pode continuar visível. Realizado não cria evento. | Pub · RF-06, RN-12, RN-13, RN-18 |
| Agenda. Divulgação | `local`, `descricao`, `linkExterno`, `linkMapa`, `capaMidia`, `altNoUso`, `destaque` | O. HTTP ou HTTPS sem credenciais. Mídia publicada exige alt. Destaque respeita o âmbito. A restauração editorial produz rascunho. | Pub · RF-06, RN-06, RN-15 |
| Eventos. Identificação e divulgação | `titulo`, `categoria`, `periodo`, `descricao`, `capaMidia`, `altNoUso` | P título, categoria, tempo conhecido, descrição, capa e alt válido. Aceitar ano conhecido. Rascunho pode ficar incompleto. `cidade`, `estado`, `local`, `destaque` e `galeria` são O. `videoMidia` preserva a referência anterior. | Pub · RF-07, RF-09, RN-12, RN-13, RN-15 |
| Eventos. Vínculo e reaproveitamento | `regional` e `compromisso` relações | Unidade Cond. se regional. Vínculo O, no mesmo âmbito, no máximo um evento direto por compromisso. `reaproveitarCompromisso` copia os campos compatíveis para um novo rascunho com validação de categoria e mídia. As duas origens permanecem independentes. | Adm para vínculo, Pub para unidade na projeção · RF-07, RN-05, RN-12 |
| Filantropia. Identificação e classificação | `titulo`, `cidade`, `estado`, `descricao`, `periodo`, `apresentacao`, `regional` | P identificação, tempo conhecido e apresentação. Unidade Cond. quando houver responsabilidade regional. `recente` e `historica` são escolhas editoriais explícitas, independentes de destaque, atividade e publicação. Somente o Geral administra e consulta. | Pub conforme projeção · RF-08, RN-06, RN-13 |
| Filantropia. Dados opcionais | `instituicao`, `tiposAcao` relações múltiplas distintas, `destaque`, `impacto`, `quantidadeBeneficiarios`, `publicoAtendidoInstituicao` | O. Indicadores exigem referência interna e verificação para os valores informados, com responsável e data. Quantidades inteiras não negativas. Ausência permanece nula. Público institucional e beneficiários diretos têm significados distintos. | Pub só para dados confirmados, Rest para a evidência · RF-08, RN-14, RNF-03 |
| Filantropia. Galeria e autorização | `galeria` composição com `midia`, `altNoUso` e `poster`, `divulgacao` por item | Mídia O. Cada uso exige autorização explícita no contexto da ação, com finalidade, situação, verificador, data, referência interna e vínculo à versão do derivado e do pôster. A prontidão e a aprovação editorial continuam requisitos independentes. Pendência ou revogação impede divulgação. | Pub para derivados autorizados, Rest para evidência · RF-08, RF-09, RN-14, RN-15 |

As galerias de Eventos e Filantropia registram a ordem e relações SQL para mídias e pôsteres. O uso exige titularidade e escopo válidos. O contrato mínimo vincula a autorização de Filantropia ao uso verificado. As evidências opacas e assinaturas internas ficam fora da projeção, dos logs e da trilha de auditoria. Alterar ou remover indicadores invalida a confirmação corrente, mesmo se os valores anteriores forem reinseridos. Substituir mídia, pôster explícito ou finalidade, ou alterar o contexto da ação, invalida a autorização correspondente. A verificação explícita pode acompanhar a alteração. A passagem do tempo não muda situação ou apresentação.

### 3.5. Mídias e galerias

Geral administra conforme a matriz de acesso. Regional usa e gerencia mídias e galerias autorizadas de sua unidade. Processamento pronto, aprovação editorial e presença numa release são condições diferentes. Original, rascunho, prévia e evidência de autorização permanecem privados. A elegibilidade administrativa define quais unidades podem receber contas Regionais. A titularidade da mídia permanece vinculada ao âmbito definido no envio. Processar mídia de uma unidade exige unidade ativa e autoridade vigente de quem solicitou o trabalho, inclusive quando o Geral administra uma Subsede Representativa. A fila revalida essas condições antes de confirmar derivados. [RF-09, RN-05, RN-14, RN-15 e RN-22](ADMIN_PROJECT_SPEC.md) · [Arquitetura de mídia](ADMIN_ARCHITECTURE.md) · [Validação atual](admin/src/media/approval.ts)

| Campo | ID e tipo lógico | Obrigação, padrão e restrições | Classe e fonte |
| --- | --- | --- | --- |
| Identidade e origem do envio | `uuid` UUID, `arquivo` texto, `tipo` enum, `tamanho` inteiro em bytes | S na reserva. UUID único. Tipos atuais `imagem` e `video`. Validar tipo real e tamanho do conteúdo, sem confiar no nome enviado. | Adm, nunca usar nome do original como endereço público · RF-09, RN-15 |
| Escopo e autoria | `regional` relação, `operador` referência de conta, `operador_processamento` referência interna opcional de conta | S deriva escopo nacional ou regional. Operador obrigatório na operação. Revalidação para evitar acesso por efeitos indiretos. | Rest · RN-03, RN-05, RN-15 |
| Fase, aprovação e tentativas | `fase` enum, `publicado` booleano, `tentativa` contador, `expira` instante, `erro` código | S. PoC inicia em `reservada`, `publicado=false` e `tentativa=0`. Fases atuais `reservada`, `recebendo`, `pendente`, `processando`, `pronta`, `falhou`. `publicado` representa aprovação explícita no recorte atual. | Adm para estado e falha sanitizada, Rest para metadados da fila · RF-09, RNF-11 |
| Integridade e derivados | `mime` texto, `digest` SHA-256, `largura`, `altura` inteiros, `duracao` decimal, `origem`, `otimizado`, `miniatura`, `poster` referências de objeto | S após validação quando aplicável. A integridade e a prontidão são condições para servir resultados. A deduplicação opera no mesmo âmbito com identidade confirmada e sem consulta de digest pela API. | Rest para chaves e original. Pub somente referência do derivado autorizado na release · RF-09, RN-15, RNF-05 |
| Texto alternativo | `alt` texto e `altNoUso`* texto | P para cada imagem publicada, inclusive reutilizada. Permitir alt contextual e definir precedência na validação e projeção da revisão. Valores vazios, só espaços ou não descritivos não atendem. | Pub para alt efetivo · RF-09, RN-15, CA-RF-09.3 |
| Seleção de pôster | `poster` derivado automático, `segundo` número, `posterior` ID de mídia | Cond. ao publicar vídeo ter pôster válido. Automático, outro quadro ou imagem personalizada existente, pronta, validada, no mesmo âmbito e explicitamente aprovada com alt. Propor tornar `posterior` uma relação tipada mantendo os IDs existentes. | Pub para derivado aprovado, Adm para edição · RF-09, Design System 6.9 |
| Galeria. Contexto e itens | `galeria` e `revisaoGaleria` em Eventos e Filantropia. `id`, `midia`, posição, `altNoUso` e `poster` por item | O, até 100 itens de foto ou vídeo. Cada item tem ID permanente atribuído pelo servidor. A posição é única no contexto e reordenável. A utilização identifica o consumidor, o item e a versão pertinente. Após a criação, alterações de galeria exigem a revisão consultada pelo cliente. | Adm para edição, Rest para evidências, Pub conforme autorização e projeção suportada · RF-09, RN-08, RN-15 |
| Integridade de usos e retenção | `referencias`* projeção de relações ativas, rascunhos e revisões; autorização de uso restrita | S. Impedir descarte com referência atual ou retida. Retirar publicação segundo autorização vigente. Revogação urgente pelo Geral preserva as evidências e bloqueia reintrodução por rollback. O arquivamento preserva referências. A exclusão definitiva e seus prazos aguardam definição. | Rest · RN-15, RN-20, RN-22 |

A 04C.05.01 mantém IDs, UUIDs, titularidade, autoria e estado operacional em `midias`. `midias_versoes` guarda UUID próprio, sequência por mídia, predecessor, metadados técnicos, verificador, data, correlação e chaves privadas com SHA-256 e tamanho por arquivo. Uma versão de vídeo com pôster personalizado fixa também o UUID da versão da imagem. A chave composta impede que a versão vigente pertença a outra mídia. As versões confirmadas têm proteção SQL contra alteração e exclusão ordinárias.

O worker valida os bytes e confirma versão e ponteiro em uma transação. A função SQL confere autoridade, geração, prazo da tentativa, quarentena e ausência de intenções de segurança pendentes. Novos derivados pertencem à tentativa vigente. Uma troca apenas de pôster pode reutilizar o derivado do próprio vídeo quando chave, SHA-256 e tamanho correspondem à versão confirmada anterior. A prévia de mídia versionada segue as referências confirmadas, inclusive a versão fixada para o pôster. A leitura legada é identificada separadamente.

Os registros de versão em PostgreSQL são imutáveis no fluxo ordinário. SHA-256 comprova a correspondência dos bytes quando recalculado. A função SQL compara as provas declaradas e as referências, enquanto a aplicação verifica fisicamente os objetos. O comprometimento do processo ou da credencial SQL do runtime pode produzir provas ou autoria declaradas falsas. A integridade física depende também da identidade durável e da proteção do objeto no armazenamento.

A geração monotônica invalida as verificações de Filantropia mesmo quando metadados técnicos voltam aos valores anteriores. A verificação vincula identidade e geração da mídia e do pôster, e os rótulos administrativos preservam versão e geração. Uma troca externa de objetos seguida de retorno aos mesmos bytes pode passar despercebida sem um evento no PostgreSQL. A conciliação legada é explícita e exige objetos disponíveis, original com digest e tamanho preexistentes e derivados tecnicamente compatíveis. Reservas, tentativas e falhas não recebem versão confirmada por migração. Autorizações legadas cujo vínculo não pode ser provado exigem nova verificação, com histórico preservado. Publicação e recuperação verificam os bytes contra os hashes confirmados. O contrato v1 e seus artefatos permanecem preservados.

A 04C.05.02 registra uma utilização permanente por entidade, consumidor e campo ou item. O item de galeria usa identidade independente da ordem. As chaves estrangeiras dos consumidores e as verificações de âmbito mantêm as referências nacionais e regionais isoladas. A revisão monotônica registra alterações relevantes e preserva a identidade nas alterações editoriais compatíveis.

A 04C.05.04 consolida as relações existentes. O sistema rejeita IDs duplicados ou de outro contexto. A reinclusão de um item no mesmo contexto preserva o histórico de impedimentos e exige revalidar a autorização invalidada. O alt contextual válido tem precedência sobre o alt padrão para o uso, e o rascunho pode ter alt pendente. Um pôster contextual de vídeo tem referência e autorização próprias. O `videoMidia` legado dos Eventos permanece disponível no seu campo original. Filantropia mantém a verificação explícita por uso, exclusiva do Geral. [Implementação e operação](admin/README.md#processamento-e-galerias-na-etapa-04c0504)

A revisão da galeria é um contador monotônico por consumidor, mantido na transação PostgreSQL e independente de `updatedAt`. O valor consultado acompanha edições dos itens e mudanças de contexto que afetam galerias existentes, incluindo responsabilidade regional e elegibilidade do consumidor. A recusa de uma edição desatualizada preserva ordem, identidade e autorização vigente. O versionamento editorial continua na 04C.06. [Contrato de edição](admin/README.md#precondição-de-edição-de-galeria)

A autorização durável registra a utilização, revisão, finalidade, contexto, versão e geração da mídia e do pôster, responsável, data e correlação. As verificações de Filantropia são exclusivas do Geral e incluem a referência restrita da evidência. A aprovação editorial não autoriza por si só a divulgação. Vínculos legados inequívocos são registrados sem criar autorizações retroativas. As validações consideram o histórico de autorizações e impedimentos sem reativar registros anteriores.

A revogação de segurança é exclusiva do Geral e pode alcançar uma utilização, uma versão ou o ativo inteiro, incluindo usos como pôster. A revogação global alcança versões futuras do mesmo ativo. A revogação específica não bloqueia a chave compartilhada. Se o v1 representar a referência opcional e sua origem for comprovada, a retirada contextual preserva o registro e as demais utilizações. Um pôster obrigatório do vídeo é tratado junto com essa referência. Releases retidas com referências confirmadamente atingidas saem da janela de leitura e restauração. A origem legada inconclusiva mantém pendente o efeito público e bloqueia somente o rollback que apresente referência potencialmente atingida.

O bloqueio cumulativo de chave considera autorizações vigentes e referências comprovadas nas releases ativa e retidas. A mera existência de versão ou a ausência de associação administrativa atual são insuficientes para decidir o alcance histórico. Os validadores de Sedes, Membros, Diretoria, Agenda, Eventos e Filantropia consultam o impedimento de mídia e pôster. Rascunhos continuam sujeitos às regras editoriais existentes e a publicação permanece limitada pelo contrato v1.

Outro Geral ativo pode retomar uma revogação já registrada, preservando autor, alcance, correlação e evidência originais. A tentativa recebe nova sequência de publicação e o responsável pela retomada fica em registro próprio. O diário confirma o efeito demonstrado e registra a retomada. A restauração verifica a cadeia e reaplica impedimento e trilha posteriores ao backup em quarentena. [Execução e fronteiras de confiança](admin/README.md#autorizações-e-revogações-na-etapa-04c0502)

A 04C.05.03 acrescenta `midias_objetos` e `midias_objetos_vinculos`. Cada objeto possui UUID permanente, âmbito, ambiente, destino, bucket, chave física, `VersionId`, SHA-256, tamanho, MIME, receita, ativo de origem e data. As chaves nas provas de versão continuam lógicas. A confirmação exige todos os vínculos físicos com destino e integridade compatíveis e faz nova verificação de identidade imediatamente antes da escrita. A exceção legada exige proveniência registrada na migração. A conciliação pode abranger versões históricas e adotar cópias verificadas de arquivos anteriores ao versionamento, preservando as provas originais.

`midias_objetos_incidentes` guarda divergências físicas comprovadas em uma transação independente. Um incidente impede os vínculos do mesmo objeto mesmo após retorno da versão original e permanece distinto das revogações por utilização, ativo ou versão. Falhas transitórias recusam a operação e permitem repetição. Alterações nunca observadas cujo histórico tenha sido removido por credenciais privilegiadas podem permanecer indetectáveis. A identificação de um incidente preserva a última release ativa e deixa a retirada pública, as URLs e o cache sob o protocolo de publicação.

A deduplicação verifica a versão física, a integridade e a compatibilidade da receita no mesmo âmbito, sob bloqueio por conjunto de atributos. Ativos, versões, aprovação editorial e autorizações seguem independentes. O Geral pode criar uma fotografia nacional a partir da versão vigente e íntegra da fotografia de um membro ativo da unidade. `midias_reaproveitamentos` conserva a origem, o membro, a versão nacional, o contexto, a autoria, a data e a correlação. A revogação global da origem alcança referências derivadas. A revogação de versão segue a linhagem daquela versão. Uma revogação por utilização permanece contextual. O compartilhamento físico por deduplicação mantém autorizações independentes.

`midias_arquivamentos` registra um estado reversível, em separado da fase de processamento, aprovação e revogação. Bloqueia novas atribuições e conserva os vínculos anteriores. As versões confirmadas e os objetos registrados são retidos. O backup usa as versões físicas fixadas, armazena binários por checksum e preserva os vínculos e a linhagem na cópia do banco. A restauração mantém quarentena, conserva incidentes e verifica os novos IDs físicos em um mapa do objeto lógico para a cópia isolada. Evidência insuficiente sobre incidentes posteriores ao backup exige reconciliação antes de qualquer promoção. [Operação, contabilização e limites](admin/README.md#reutilização-protegida-e-retenção-na-etapa-04c0503)

### 3.6. Publicações, releases e segurança

Publicação regional autorizada é direta, com confirmação explícita da revisão e validação no backend. Rollback de release inteira e revogação urgente de mídia são operações do Geral. Despublicação e restauração editorial continuam vinculadas ao conteúdo autorizado. [RF-12 e RN-18 a RN-21](ADMIN_PROJECT_SPEC.md) · [Central de Publicação](ADMIN_DESIGN_SYSTEM.md#610-central-de-publicação) · [Arquitetura](ADMIN_ARCHITECTURE.md)

| Campo ou estrutura | ID e tipo lógico | Obrigação, padrão e restrições | Classe e fonte |
| --- | --- | --- | --- |
| Identidade, idempotência e destino do pedido | `publicacoes.id` inteiro, `chave`, `assinatura` textos, `release` UUID, `ambiente` enum | S. Unicidade de chave e UUID de release. Pedido durável e revisões coerentes, com separação por ambiente. | Rest, projeção do estado para console autorizado · RF-12, RN-19, fila atual |
| Autor, escopo e intenção | `operador` referência, `escopo` referência opcional, `pedido` JSON validado | S. A intenção atual distingue publicação de seleções, rollback de release e revogação de mídia. Restringir restauração de release e revogação ao Geral, sem ampliar acesso do titular original na revalidação. | Rest · RN-03, RN-18 a RN-20, projeção atual |
| Execução | `estado` enum, `tentativas` inteiro, `expira` instante, `erro` código, `etagEmAtivacao` texto | S. Estado inicial `pendente`, tentativas `0`. O trabalho pode assumir `processando`, `publicado` ou `falhou`. Ao restaurar o banco, a recuperação grava `quarentena` nos trabalhos `pendente`, `processando` ou `falhou` e limpa a expiração. Trabalhos `publicado` conservam seu estado. Resultado incerto exige reconciliação antes de repetir; publicação anterior segura permanece. | Adm para estado e erro sanitizado, Rest para controle · RF-12, RN-19, RNF-11 · [Fila](admin/src/publication/queue.ts) · [Recuperação](admin/src/security/recovery.ts) |
| Release imutável | `versao`, `id`, `sequencia`, `ambiente`, `solicitadoEm`, `arquivos`, `midias` | S. Artefatos versionados com referências e checksums. Um registro de origem pode aparecer em vistas diferentes da mesma projeção. Adicionar Filantropia e outros campos requer evolução explícita do produtor e consumidor. | Pub para artefatos e referências permitidas, Rest para origem e operação · RN-12, RN-21, contrato v1 |
| Manifesto e evidências | `ativa`, `anteriores`, `revogados`, `geracao`, `linhagem`, `revisao`, `diario`, `bloqueio`; `poc_security_intents`, `poc_security_effects`, testemunho e recibos | S, conforme protocolo existente, incluindo manifesto inicial sem release ativa, CAS e reconciliação. Histórico e revogações preservados. Evidência de segurança não vira conteúdo editorial. | Operacional, Rest para evidências e controles fora do contrato público · RN-07, RN-19 a RN-22, Etapa 04B |
| Guarda do banco | `poc_recovery_guard.bloqueado` booleano | S. A restauração ativa a guarda no banco de destino. A verificação do runtime exige a guarda explicitamente liberada. Esse controle vale para o banco, inclusive quando não há trabalhos na fila. | Rest · [Recuperação](admin/src/security/recovery.ts) · [Verificação da guarda](admin/src/security/database.ts) |

A suspensão pelo protocolo restringe operações afetadas por uma intenção pendente e pela barreira `bloqueio` do manifesto. Com resultado incerto, a suspensão permanece até a reconciliação e a liberação da barreira conforme as evidências. A última release segura permanece disponível. [Segurança e consistência distribuída](ADMIN_ARCHITECTURE.md#6-segurança-e-consistência-distribuída) · [Contrato do manifesto](admin/src/publication/contract.ts)

A Central de Publicação apresenta os estados operacionais definidos no Design System conforme a evidência disponível, incluindo Pendente, Validando, Processando, Preparando página pública, Ativada em propagação, Concluída, Falha confirmada, Resultado em verificação e Suspensa por segurança. Esses rótulos descrevem a operação para o usuário e podem depender de evidências além de `publicacoes.estado`. [Design System 6.10](ADMIN_DESIGN_SYSTEM.md#610-central-de-publicação)

```mermaid
flowchart LR
    draft["Rascunho de conteúdo"] --> preview["Prévia privada"]
    preview --> check["Confirmação explícita e validação no backend"]
    check --> job["Pedido persistido"]
    job --> run["Processamento e revalidação"]
    run --> act["Ativação verificada da release"]
    run --> safe["Falha ou incerteza: preservar última release segura"]
    safe --> reconcile["Reconciliação e nova tentativa autorizada"]
    reconcile --> run
    act --> site["Site estático lê artefatos aprovados"]
```

### 3.7. Auditoria, histórico e configurações

Auditoria é a trilha de operações, com autoria, correlação, escopo e valores pertinentes. Backup e recuperação operacional preservam conjuntos de dados e releases. O versionamento editorial guarda revisões de cada registro e permite restaurá-las como rascunho sob autorização vigente. Eventos e Filantropia ainda aguardam versionamento editorial individual completo, obrigatório na futura implementação de auditoria e histórico. Configurações institucionais e catálogos são geridos pelo Geral. Uma preferência da própria conta ou telemetria de infraestrutura pertence a outro contexto. [RF-10 a RF-12, RN-03, RN-17 e RN-20](ADMIN_PROJECT_SPEC.md) · [Design System 6.12](ADMIN_DESIGN_SYSTEM.md#612-auditoria-e-histórico) · [Design System 6.13](ADMIN_DESIGN_SYSTEM.md#613-minha-conta-e-configurações-globais) · [ACLs e limites da auditoria](admin/README.md#migrações-e-privilégios)

| Campo ou estrutura | ID e tipo lógico | Obrigação, padrão e restrições | Classe e fonte |
| --- | --- | --- | --- |
| Auditoria. Identidade, instante e autoria | `poc_audit.id` UUID, `instante` instante, `operador` referência lógica, `processo` texto | S. UUID e instante gerados. Preservar o identificador estável do responsável em `operador` quando a ação for atribuível a uma conta, ou identificar o processo quando sistêmico. A autoria permanece interpretável após mudança de nome, atribuição ou situação da conta. | Rest, consulta autorizada · RF-11, RN-17 |
| Auditoria. Perfil e contexto regional históricos | `perfilNaOperacao`* vocabulário Geral ou Regional, `unidadeDoOperadorNaOperacao`* identificador estável de unidade | S. Preservar no evento o perfil no momento da ação atribuída a uma conta e sua unidade de atuação quando aplicável. Os campos propostos registram esse contexto separadamente das atribuições atuais da conta e do âmbito do registro afetado. A consulta continua sujeita à autorização vigente. | Rest, consulta autorizada · [Design System 6.12](ADMIN_DESIGN_SYSTEM.md#612-auditoria-e-histórico) |
| Auditoria. Alvo, escopo e contexto | `ambiente`, `regional`, `entidade`, `registro`, `operacao`, `resultado`, `correlacao`, `janela`; `anterior`, `novo` JSON sanitizado | S. Registrar em `regional` o âmbito regional do evento conforme a operação e identificar o alvo quando aplicável. Valores pertinentes, sem senha, token, segredo ou documento desnecessário. ACLs e trigger protegem registros existentes. O `INSERT` do runtime tem limite conhecido de autenticidade. | Rest, Geral e Regional com escopo autorizado · RN-03, RN-17, RNF-03, RNF-11 |
| Histórico. Revisão e dados | `_agenda_v` no recorte atual; `versao`*, referência ao registro, revisão anterior, titularidade e referências de mídia | S. Preservar autoria e integridade dos vínculos. Restauração autorizada vira rascunho. Comparação e retenção não expõem versões de outro âmbito. | Rest · RF-11, RN-15, RN-20 |
| Configuração. Dados institucionais | `configuracoes`* global do Payload; `nomeInstitucional`*, `contatos`*, `redesSociais`*, `midiasInstitucionais`* | O Global nativo é uma opção para campos institucionais futuros. O mapeamento encontrou fontes públicas, mas a edição e a projeção desses campos ainda exigem autorização específica. | Adm, Pub apenas para projeção autorizada · RN-06, Design System 6.13 |
| Catálogo. Identidade e ciclo de vida | `codigo`, `nome` textos, `ordem` inteiro, `ativo` booleano | C nos catálogos de patentes, categorias de atividades e tipos de Filantropia. Código estável. Inativação reversível preserva histórico e restringe novas atribuições. | Adm, rótulo Pub quando usado · Design System 6.13 |
| Configuração. Limites operacionais | `midias_politica_cotas`, `midias_cotas_unidades`, `midias_envios_cota` | Cotas em bytes inteiros, em regime compartilhado inicial ou distribuído após ativação pelo Geral. Nacional tem cota própria, independente de unidade Sede Nacional. Distribuição e consumo comprometido cabem no limite global. Tetos técnicos, credenciais, deploy e segurança ficam protegidos. | Rest para política, Adm para consumo do próprio âmbito · RNF-02, RNF-10, Design System 6.13 |

A 04C.05.05 permite editar a distribuição operacional mediante revisão e aprovação atômica. O consumo lógico contabiliza cada ativo uma vez, incluindo uma reserva ou escrita inconclusiva ainda sem original registrado. O consumo físico contabiliza cada identidade física registrada uma vez. Os totais físicos e a soma de bytes por versão respondem a perguntas diferentes e têm sobreposição. A alocação operacional e os inventários locais subsidiam a homologação futura de capacidade, retenção e custo. [Configurações, cotas e matriz institucional](admin/README.md#configurações-globais-e-cotas-na-etapa-04c0505)

A serialização de cotas usa a trava `502011` após as guardas e os bloqueios de conta, unidade ou mídia pertinentes à operação. Reservas que atravessam o prazo, vínculos de originais e registros de escrita durável são reavaliados dentro da trava. A versão interna da linha de política protege contra snapshots desatualizados sem avançar a revisão pública de uma distribuição. A transferência de mídia fica fora da trava. Escritas inconclusivas permanecem contabilizadas até confirmação ou evidência suficiente de ausência de escrita ou de limpeza. O vínculo com o armazenamento depende da evidência do coordenador, e a contenção sob carga real segue para homologação. [Protocolo de cotas](admin/README.md#política-consultas-e-reservas)

## 4. Catálogos e decisões

| Tema | Classificação | Contrato e encaminhamento |
| --- | --- | --- |
| Tipos de unidade | Aprovada | Sede Nacional, Regional, Subsede e Subsede Representativa. Distinguir o tipo organizacional da existência de página própria. A representação sem página mantém sua entrada institucional. Preservar nomes, localidades e identidade pública. |
| Elegibilidade e estrutura institucional | Aprovada | Sede Nacional, Regional e Subsede admitem contas Regionais. Subsede Representativa é gerida pelo Geral. A classificação não concede escopo nacional. A organização é plana, sem unidade superior ou herança de permissões. |
| Mudança de classificação | Aprovada | O Geral pode alterar a classificação com auditoria, preservando ID, slug, vínculos e histórico. Resolver atribuições incompatíveis explicitamente antes da mudança, sem alterações automáticas de contas. |
| Página própria | Aprovada | Indicador independente da classificação, gerido pelo Geral. A configuração não cria nem remove URLs. |
| Representantes | Aprovada | Suportar um ou mais representantes, vínculo autorizado a membro da mesma unidade e referência textual histórica, sem inventar membros ou conceder autoridade. |
| Identificação do acervo | Pendente de validação institucional | Confirmar localidades, slugs e referências históricas no mapeamento do acervo. |
| Patentes | Aprovada | Patente é distinta de cargo. Os valores que identificam os membros no acervo devem ser preservados. |
| Catálogo de patentes | Aprovada | Nômade (`nomade`), Cardeal (`cardeal`), Bispo (`bispo`), Bispa (`bispa`) e Padre (`padre`). O Geral gerencia o catálogo por código estável e ordem de exibição. Regional consulta dados de cadastro. A ordem não define hierarquia. |
| Cargos | Aprovada | Cargo admite repetição na Diretoria e é independente de patente. Partir do registro textual de cargo no fluxo de Diretoria. Confirmar grafias na revisão do acervo. |
| Catálogo dinâmico | Aprovada | O Geral administra categorias e tipos por ID e código permanentes, denominação editável, ordem inteira e situação. Regional consulta as categorias de Agenda e Eventos. A inativação preserva vínculos anteriores e bloqueia novas atribuições, sem alterar releases. |
| Categorias compartilhadas | Aprovada | Sede Aberta, Bate e Volta, Encontro Nacional, Encontro Motociclístico, Aniversário, Confraternização, Ação Social, Inauguração e Outros. Iniciar com todos aplicáveis aos dois módulos. O Geral ajusta aplicabilidade por módulo. |
| Situações da Agenda | Aprovada | A confirmar, Confirmado, Adiado, Cancelado e Realizado. Apenas ações explícitas mudam a situação. |
| Precisão temporal | Aprovada | Datas civis completas ou parciais, períodos com precisão independente e data a definir com previsão opcional na Agenda. |
| Vínculo Evento–Agenda | Aprovada | Opcional, explícito, no mesmo âmbito, com unicidade por compromisso. O reaproveitamento gera dados próprios, sujeitos à autorização e revisão de mídia. |
| Tipos de Filantropia | Aprovada | Seleção opcional, múltipla e sem duplicatas. Doação de alimentos, Doação de roupas e agasalhos, Doação de materiais de higiene, Doação de brinquedos, Doação de materiais escolares, Doação financeira, Campanha de arrecadação, Visita solidária, Inclusão e lazer, Trabalho voluntário, Doação de sangue e Outros. |
| Apresentação de Filantropia | Aprovada | Coleção única, com classificação recente ou histórica atribuída explicitamente pelo Geral. |
| Indicadores de Filantropia | Aprovada | Distinguir impacto qualitativo, beneficiários diretos e público atendido pela instituição. Divulgar somente valores confirmados. |
| Autorização de mídias | Aprovada | Verificar por finalidade, contexto e versão, com evidência restrita. Mudança incompatível, pendência ou revogação impede o uso. |
| Estados internos e situação de negócio | Aprovada | Ciclos editorial, de processamento e de publicação têm semânticas distintas. Proteger transições operacionais com o protocolo vigente. Rótulos de interface podem acompanhar os códigos internos definidos em cada contrato. |
| Configurações e preferências | Aprovada | Geral administra configurações institucionais. Preferências de Minha Conta são do próprio usuário. Parâmetros de ambiente, segredos e controles de infraestrutura seguem gestão protegida. |
| Campos das configurações globais | Proposta técnica | Nome institucional, contatos, redes sociais, mídias institucionais e cotas dentro dos limites homologados. Confirmar quais dados efetivamente precisam de edição e de projeção pública. Campos de mapa e integração permanecem condicionados à validação do mecanismo e do acervo. |
| Autenticação, retenção e remoção permanente | Reservada para etapa futura | Autenticação e permissões definitivas seguem a Etapa 05. Definir procedimento de retenção, exclusão controlada e comprovação operacional nas etapas responsáveis, respeitando RN-22. |

[Requisitos dos catálogos e permissões](ADMIN_PROJECT_SPEC.md) · [Design System 6.13](ADMIN_DESIGN_SYSTEM.md#613-minha-conta-e-configurações-globais)

## 5. Compatibilidade com o site institucional

| Acervo consultado | Evidência e necessidade para o contrato |
| --- | --- |
| Unidades com página própria | O site tipa `Sede`, `Regional` e `Subsede`, com slugs usados nas rotas estáticas. Há capa, alt opcional na origem, endereço e dados de mapa, incluindo coordenadas e URL. Preservar a correspondência do slug, validar contato e mapa, manter as coordenadas disponíveis e registrar lacunas de alt para revisão. [Dados de sedes](web/data/sedes/sedes.ts) · [Rota por slug](web/app/sedes/%5Bslug%5D/page.tsx) |
| Subsedes Representativas | O registro separado traz identificador, localidade, representante e contato que pode estar ausente ou ser provisório. Preservar as referências e validar qualquer contato antes de publicar. Manter o formato sem rota própria quando aplicável. [Representações](web/data/sedes/representative-subsedes.ts) |
| Diretoria e membros | A Diretoria reaproveita uma referência do acervo de membros de Brasília. Preservar identidade, ordenação, fotos e rótulos de origem para confirmar o mapeamento entre cargo e patente. A projeção nacional continua sob decisão do Geral. [Diretoria](web/data/leadership.ts) · [Membros de Brasília](web/data/sedes/brasilia/members.ts) |
| Agenda | Existem rótulos de data mantidos editorialmente, entradas com data a definir, períodos e âncoras de mês. Vincular visões da Agenda e da unidade por mapeamento validado, tratando períodos entre meses e a precisão disponível. [Agenda](web/app/agenda/page.tsx) · [Compromissos de Brasília](web/data/sedes/brasilia/open-house-events.ts) |
| Eventos e galerias | A página geral referencia seções regionais, como `/sedes/brasilia#sede-aberta-11-04-26`, e uma página nacional canônica com seções `#encontro-nacional` e `#estrada`. Preservar URLs, âncoras, ordem das galerias, arquivos e metadados, inclusive alt e pôster por vídeo. [Eventos](web/app/eventos/page.tsx) · [Encontro Nacional](web/app/eventos/encontro-nacional/page.tsx) |
| Filantropia | A página diferencia conteúdo recente de histórico, com âncoras próprias de ações. Preservar datas parciais, referências e mídias que tenham divulgação autorizada. Números e beneficiários permanecem ausentes quando não confirmados. [Filantropia](web/app/filantropia/page.tsx) |
| Metadados e SEO | Inventariar títulos, descrições, URLs canônicas e metadados de compartilhamento a partir do layout e das páginas de origem. Conferir a indexação e a compatibilidade da geração estática com as URLs alimentadas pela release. [Layout público](web/app/layout.tsx) · [Metadados do Encontro Nacional](web/app/eventos/encontro-nacional/page.tsx) |

Para a Etapa 10, propõe-se um mapeamento de origem com referência legada, ID do domínio, URL e âncora públicas, unidade validada, versão de origem e lacunas para revisão. Aplicar o mapa para preservar relações em reimportações e exportações, evitar duplicidades e comparar o acervo público antes e depois da integração. Manter as referências históricas existentes durante a revisão de lacunas, inclusive de descrição, capa e alt. Nenhuma lacuna justifica preencher informações desconhecidas ou despublicar automaticamente. [RN-13, RN-21, RNF-12, RNF-15 e critérios correspondentes](ADMIN_PROJECT_SPEC.md) · [Arquitetura da publicação](ADMIN_ARCHITECTURE.md)

### Compatibilidade de identificadores

A proposta mantém os identificadores adequados já usados por API e persistência. A mudança de `posterior` de número para relacionamento requer migração de referências e avaliação da coluna física, dos joins e do DTO. A substituição da capa experimental `capa` por referência a `capaMidia`, onde aplicável, requer mapeamento e revisão dos registros sem referência verificável. A adoção de itens ordenados para mídias hoje ligadas por `videoMidia` deve transportar o vínculo e sua ordem. As mudanças são propostas de representação sujeitas à revisão, com efeitos sobre consultas, índices, geração de tipos, projeções, versões e autorizações. `titulo`, `nomePublico`, `regional` e os IDs de URLs e âncoras mantêm a identidade descrita no dicionário. Nenhuma renomeação física é aprovada nesta etapa.

## 6. Sequência proposta da Etapa 04C

| Etapa | Entrega e dependências |
| --- | --- |
| 04C.01 — Contrato e inventário do domínio | Inventário, modelo lógico, rastreabilidade e questões para validação. Referência para todas as etapas seguintes. |
| 04C.02 — Identidade e estrutura organizacional | Consolidar as bases de contas, unidades e titularidade com as seis decisões institucionais aprovadas. |
| 04C.03 — Membros e Diretoria Nacional | Usar unidades e titularidade de 04C.02. Confirmar o mapeamento de cargo e patente e estabilizar o contrato mínimo de referências de mídia antes de implementar as coleções consumidoras. |
| 04C.04 — Agenda, Eventos e Filantropia | Usar unidades de 04C.02 e a representação de datas e reutilização deste contrato. Aplicar os catálogos e as regras de vínculo aprovados na 04C.04. Estabilizar o contrato mínimo de referências de mídia antes de implementar as coleções consumidoras. |
| 04C.05 — Mídias, Galerias e Configurações | Consolidar processamento de mídia, galerias, configurações, cotas e catálogos a partir do contrato mínimo de referências. A entrega inclui o reaproveitamento protegido de fotografias regionais pela Diretoria. |
| 04C.06 — Validação integrada do domínio | Validar integridade, permissões e isolamento, transições, recuperação, retenção de referências, exportação e compatibilidade com dados representativos após 04C.02 a 04C.05. Verificar dependências e pendências do versionamento e da restauração editorial de Eventos e Filantropia e registrar sua cobertura nos RF-11 e RF-12. |

Para 04C.03 e 04C.04, o contrato mínimo deve fixar o identificador da mídia, a forma do vínculo e as condições de titularidade, autorização e validação no uso. O processamento completo, as galerias e as configurações seguem na Etapa 04C.05. [Mídias e galerias](#35-mídias-e-galerias)

A migração `20261201_130216_atividades` mantém os nove passos anteriores e semeia somente os dois catálogos aprovados. Preserva IDs, versões, referências a mídia, inclusive `videoMidia`, e datas desconhecidas. Vínculos legados duplicados ou entre âmbitos impedem a migração até revisão explícita. A prontidão verifica restrições, triggers e privilégios. A reversão exige recuperação a partir de backup verificado.

Agenda, Eventos e Filantropia exigem evolução coordenada de produtor e consumidor para novas projeções. Permanecem válidas a leitura, retirada autorizada, restauração elegível e revogação de releases v1 existentes. A validação local usa Sedes em ativações reais e fixtures de Agenda e Eventos para conferir o contrato legado, a integridade de mídia e a recuperação.

**Critério de aceite obrigatório da Etapa 04C.05.** O Geral autoriza explicitamente o reaproveitamento em uma referência nacional independente e protegida. O fluxo preserva a origem e a integridade do arquivo, mantém as versões referenciadas e impede que alterações regionais alterem automaticamente a referência nacional. Distingue alterações editoriais de revogação global e comprova que a revogação afeta todas as utilizações, inclusive releases retidas, sem ampliar permissões de leitura ou gestão. O bloqueio de reaproveitamento entre âmbitos permanece até o cumprimento desse critério. A publicação definitiva de membros e diretores depende também da evolução coordenada do contrato público. [RF-03, RN-05 e RN-15](ADMIN_PROJECT_SPEC.md)

A 04C.05.02 mantém como critérios obrigatórios a autorização durável, a revogação por uso, versão e ativo, a proteção de releases retidas e o isolamento administrativo. A 04C.05.03 acrescenta identidade física fixada, deduplicação no mesmo âmbito, reaproveitamento nacional protegido e retenção. A 04C.05.06 consolida a evidência local desses controles, inclusive o reaproveitamento da fotografia regional pela Diretoria e a recuperação das referências em quarentena. A Etapa 11 deve homologá-los no armazenamento real, inclusive IAM, origem, URLs diretas, cache e recuperação. A liberação depende também da verificação no pipeline e da evolução coordenada da projeção pública. [Relatório de integração](ADMIN_MEDIA_INTEGRATION_REPORT.md)

### Decisões e entregas da Etapa 04C.05

| Decisão aprovada | Contrato |
| --- | --- |
| 00 | Seis entregas, com PR e revisão individual. |
| 01 | Identidade permanente, versões imutáveis e invalidação durável. |
| 02 | Autorizações por utilização, versão, finalidade e contexto. |
| 03 | Revogação por uso e global, exclusivas do Geral quando ligadas à segurança e à privacidade. |
| 04 | Deduplicação automática no mesmo âmbito. Reutilização entre âmbitos exige autorização explícita e referência protegida. |
| 05 | Arquivamento reversível, retenção de referências e exclusão permanente somente por procedimento controlado. |
| 06 | Formatos e limites experimentais preservados. HEIC e HEVC serão avaliados posteriormente. |
| 07 | Galerias ordenáveis com referências independentes em cada contexto. |
| 08 | Configurações Globais exclusivas do Geral. |
| 09 | Cotas configuráveis dentro dos limites homologados, respeitando reservas e o teto de R$ 50,00 mensais para a infraestrutura. |

A sequência aprovada é 04C.05.01 Fundação de mídias e versionamento, 04C.05.02 Autorizações e revogações, 04C.05.03 Reutilização protegida e retenção, 04C.05.04 Processamento de mídias e galerias, 04C.05.05 Configurações Globais e cotas e 04C.05.06 Validação integrada de mídias. A validação integrada usa os recortes do contrato público v1. RF-03, RF-08, RF-09, RF-11 e RF-12 mantêm pendências. A 04C.06 deverá validar o domínio integrado e o versionamento editorial individual de Eventos e Filantropia, incluindo restauração editorial com identidade dos itens, versões utilizadas e autorizações contextuais preservadas por revisão. [Evidências, riscos e pendências](ADMIN_MEDIA_INTEGRATION_REPORT.md#pendências-riscos-e-parecer-técnico)

O roteiro aprovado preserva a Etapa 05 para autenticação e permissões, 06 para gestão da Diretoria, 07 para gestão de sedes e membros, 08 para Agenda e Eventos, 09 para Filantropia e mídias, 10 para integração com o site institucional, 11 para auditoria e homologação, e 12 para implantação em produção. [Roteiro da especificação](ADMIN_PROJECT_SPEC.md#11-roteiro-de-desenvolvimento) · [Roteiro da arquitetura](ADMIN_ARCHITECTURE.md#13-roteiro-de-implementação)

A evolução do esquema usará migrações novas e versionadas, mantendo a sequência `20261201_130207_inicial`, `20261201_130208_seguranca`, `20261201_130209_privilegios` e `20261201_130210_testemunho`. Usar um mapa verificável de IDs e relacionamentos, inclusive de versões, e preservar dados, ACLs, triggers críticos e auditoria. Alterações devem manter a verificação de prontidão sem DDL no runtime, as vinculações de autorização, o protocolo de consistência, os testemunhos, o fencing, a ativação condicional, a quarentena e a reconciliação. A exportação deve reconstruir relações, versões e referências a arquivos em ambiente autorizado. [Manifesto das migrações](admin/src/migrations/manifest.ts) · [Migrações e privilégios](admin/README.md#migrações-e-privilégios) · [RNF-15](ADMIN_PROJECT_SPEC.md)

Custo incremental de infraestrutura da Etapa 04C.01 de **R$ 0,00**. O teto operacional aprovado para o MVP continua em R$ 50,00/mês, no cenário documentado. [Estimativa de custos](ADMIN_COST_ESTIMATE.md)

## 7. Matriz de rastreabilidade e lacunas

A matriz relaciona as regras e cenários oficiais às próximas verificações do domínio. Os cenários permanecem critérios de implementação e homologação. [Especificação e critérios de aceite](ADMIN_PROJECT_SPEC.md#10-critérios-de-aceite)

| Domínio | Requisitos e regras | Critérios de aceite | Lacuna ou decisão a acompanhar |
| --- | --- | --- | --- |
| Contas, papéis e sessões | RF-01, RF-10, RN-01, RN-02, RN-03, RN-07, RN-16, RNF-02 | CA-RF-01.1, CA-RF-01.2, CA-RF-10.1, CA-RF-10.2, CA-RNF-02 | Consolidar conta individual, criação por Geral, recuperação, metadados, garantia do último Geral ativo, revogação e revalidação na inativação da unidade. |
| Painel e configurações | RF-02, RN-03, RN-06, RNF-01, RNF-02, RNF-10, RNF-11 | CA-RF-02.1, CA-RNF-01, CA-RNF-02, CA-RNF-10, CA-RNF-11 | Projetar indicadores no escopo e validar quais configurações e catálogos podem ser geridos pelo Geral. |
| Diretoria | RF-03, RN-05, RN-07, RN-08, RN-09, RNF-04 | CA-RF-03.1, CA-RF-03.2, CA-RNF-04 | Isolar a projeção nacional da regional. Implementar independência, ordenação acessível e foto com alt na publicação. |
| Unidades e Minha Sede | RF-04, RN-02, RN-04, RN-06, RN-07, RN-08, RN-11, RN-18, RN-21 | CA-RF-04.1, CA-RF-04.2, CA-RNF-02, CA-RNF-12 | Validar tipos e vínculos, os seis campos, contatos, descrição, capa e alt em unidades com página própria, além de reativação com nova sessão. |
| Membros | RF-05, RN-05, RN-07, RN-08, RN-09, RN-10, RN-14, RNF-03, RNF-04 | CA-RF-05.1, CA-RF-05.2, CA-RNF-03, CA-RNF-04 | Criar cadastro com escopo e titularidade, transferência auditada, inativação reversível e referência ao catálogo oficial e tratamento dos valores legados. |
| Agenda | RF-06, RN-06, RN-12, RN-13, RN-18, RNF-09 | CA-RF-06.1, CA-RF-06.2, CA-RF-06.3, CA-RNF-09 | Evoluir a projeção e preservar a origem única nas vistas geral e regional. |
| Eventos | RF-07, RN-05, RN-06, RN-12, RN-13, RN-18, RN-21 | CA-RF-07.1, CA-RF-07.2, CA-RNF-12 | Evoluir a projeção e preservar URLs, âncoras, ordem das galerias e dados históricos. |
| Filantropia | RF-08, RN-06, RN-13, RN-14, RN-18, RNF-03 | CA-RF-08.1, CA-RF-08.2, CA-RNF-03 | Homologar autorização, retenção e revogação por uso e evoluir a projeção pública. |
| Mídias e galerias | RF-09, RN-05, RN-08, RN-14, RN-15, RN-22, RNF-02, RNF-03, RNF-05 | CA-RF-09.1, CA-RF-09.2, CA-RF-09.3, CA-RNF-02, CA-RNF-03, CA-RNF-05 | Integrar galeria ordenada, validar o alt por uso, proteger originais e pôsteres e impedir exclusão quando houver referência protegida. |
| Publicação e recuperação | RF-12, RN-03, RN-18, RN-19, RN-20, RN-21, RNF-06, RNF-07, RNF-11, RNF-13 | CA-RF-12.1, CA-RF-12.2, CA-RF-12.3, CA-RF-12.4, CA-RNF-06, CA-RNF-07, CA-RNF-11, CA-RNF-13 | Ampliar cobertura editorial e homologar isolamento da prévia, concorrência, continuidade da release, restauração e rollback. |
| Auditoria, histórico e portabilidade | RF-11, RN-03, RN-10, RN-15, RN-17, RN-20, RN-22, RNF-03, RNF-08, RNF-15 | CA-RF-11.1, CA-RF-11.2, CA-RNF-03, CA-RNF-08, CA-RNF-15 | Consolidar versões e escopo de consulta, testar exportação reconstruível e definir procedimento de retenção e exclusão controlada. |
| Compatibilidade pública e custo | RF-04, RF-07, RF-12, RN-21, RNF-06, RNF-10, RNF-12, RNF-14 | CA-RF-12.4, CA-RNF-06, CA-RNF-10, CA-RNF-12, CA-RNF-14 | Homologar preservação de URLs e conteúdo estático. Confirmar condições de licença e custo medido dos componentes da solução. |

Permanecem os bloqueadores da arquitetura, incluindo homologação do runtime e banco definitivos, isolamento e autenticação, publicação e armazenamento com credenciais segregadas, evidências de concorrência e recuperação, privacidade, acessibilidade e custo. O inventário documenta evidências do recorte existente e o trabalho restante, sem aprovar implementação ou operação em produção. [Bloqueadores e condições de homologação](ADMIN_ARCHITECTURE.md#10-validação-e-critérios-obrigatórios-para-produção)
