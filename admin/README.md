# Portal Administrativo do MC Os Papas

O pacote privado `ospapas-admin` reúne o painel e a API do Payload CMS em Next.js App Router. O portal usa PostgreSQL e empacotamento Node.js standalone. O site institucional em `web/` tem arquivos, dependências e implantação independentes. A Etapa 04B versiona o esquema atual e separa os privilégios SQL.

[Requisitos](../ADMIN_PROJECT_SPEC.md) · [Arquitetura e bloqueadores de produção](../ADMIN_ARCHITECTURE.md) · [Design System](../ADMIN_DESIGN_SYSTEM.md) · [Custos](../ADMIN_COST_ESTIMATE.md)

## Inventário e estado

| Caminho | O que existe | Classificação |
| --- | --- | --- |
| `src/app/`, `src/payload.config.ts`, `next.config.mjs` | Painel e API do Payload, conexão PostgreSQL, App Router e `/healthz` independente do banco. | Base reutilizável. O painel definitivo e a configuração do runtime hospedado ainda dependem de implementação e homologação. |
| `src/migrations/`, `src/migrate-db.ts` | Migrações nativas do Payload, histórico em `payload_migrations` e execução sob lock de sessão. | Validado localmente em PostgreSQL 17.12. |
| `src/config.ts` | Identidade explícita do ambiente, validação de configuração privada e validações de destinos locais. | Base reutilizável. Segredos são lidos no servidor. |
| `src/access/` | Coleções de usuários, regionais, membros, Diretoria, Agenda e Eventos. Políticas de escopo, autorização por campo, vínculos, versões experimentais e proteção do último Geral. | Estrutura e controles reaproveitáveis. O modelo, as coleções do MVP e as políticas finais ainda exigem adaptação. |
| `src/media/`, `src/publication/` | Coleções de mídia e publicações, armazenamento privado, Sharp/FFmpeg, filas PostgreSQL, workers, projeção, consumidor independente e releases. | Mecanismos validados experimentalmente. Os adaptadores S3 locais, as políticas de cotas e a entrega pública real exigem adaptação e validação. |
| `src/security/` | Auditoria protegida, revalidação de autoridade, barreira de ativação, reconciliação, evidência independente, backup e restauração em quarentena. | Controles e protocolo preservados. As ferramentas de recuperação atuais são experimentais. Privilégios, procedimentos e falhas reais seguem como bloqueadores. |
| `src/experimental.ts`, `src/prepare-db.ts`, `scripts/`, `tests/` | Guarda da preparação descartável, conta fictícia, criação de buckets locais, consumidores e workers de demonstração e cinco suítes de integração. | Preparação, emuladores, fixtures e ferramentas de demonstração restritos a DEV. Suítes e cenários reaproveitáveis. |

Os relatórios registram o que foi ensaiado de fato. O protocolo de consistência e os controles de autoridade permanecem nos módulos existentes. [Fundação](../ADMIN_POC_REPORT.md) · [Acesso](../ADMIN_POC_ACCESS_REPORT.md) · [Mídia](../ADMIN_POC_MEDIA_REPORT.md) · [Publicação](../ADMIN_POC_PUBLICATION_REPORT.md) · [Segurança](../ADMIN_POC_SECURITY_REPORT.md) · [Consistência final](../ADMIN_POC_CONSISTENCY_FINAL_REPORT.md)

## Execução local descartável

Use Node.js **24.22.3 ou superior da série 24**, npm, PostgreSQL local e `psql`. Recuperação usa também `pg_dump` e `pg_restore` da mesma versão principal do servidor. Mídia usa FFmpeg/FFprobe e o Sharp incluído entre as dependências do pacote. Para os ensaios com mídia, publicação e recuperação, disponibilize Moto em loopback e FFmpeg/FFprobe no PATH.

Em `admin/`, execute `npm ci` e copie `.env.example` para `.env.poc`. Preencha somente valores fictícios e locais. Use uma senha fictícia com pelo menos 16 caracteres e e-mail no domínio `example.invalid`. Gere um segredo Payload local e, se ensaiar recuperação, uma chave diferente de 32 bytes codificada como 64 caracteres hexadecimais. Mantenha os valores fora de Git e de logs.

Em um **cluster descartável, separado e ligado apenas ao loopback**, peça ao administrador local para criar as identidades e uma base vazia com nome `ospapas_poc_*`. Use credenciais explícitas nas URLs e marque as bases fictícias. A marca e o endereço são conferidos pela própria conexão do Payload em DEV, inclusive no comando de migração. As demais ferramentas experimentais mantêm a verificação de destino. Fora do cluster descartável, mantenha a marca ausente.

```sql
CREATE ROLE ospapas_runtime NOLOGIN;
CREATE ROLE migrador LOGIN;
CREATE ROLE aplicacao LOGIN IN ROLE ospapas_runtime;
CREATE ROLE restaurador LOGIN;
CREATE DATABASE ospapas_poc_dev OWNER migrador;
CREATE DATABASE ospapas_poc_restauro OWNER restaurador;
COMMENT ON DATABASE ospapas_poc_dev IS 'ospapas-poc-disposable';
COMMENT ON DATABASE ospapas_poc_restauro IS 'ospapas-poc-disposable';
```

Defina as senhas localmente fora do histórico SQL, por exemplo com `\password` em uma sessão administrativa de `psql`. Use o grupo `ospapas_runtime` sem login e sem atributos elevados. Restrinja conexões de cada identidade às bases necessárias na configuração do cluster. Mantenha proprietário e restaurador fora da associação do papel de runtime. Configure `DATABASE_URL` com a identidade `aplicacao`; injete `DATABASE_MIGRATION_URL` com a identidade `migrador` apenas no comando de migração. Gere `DB_COORDINATION_KEY` de 32 bytes em hexadecimal, exclusiva por base e diferente de `PAYLOAD_SECRET` e da chave de backup. Injete-a por canal privado durante a migração e o runtime. Execute o primeiro bootstrap de dados separadamente com a conexão de runtime.

Use o mesmo procedimento para os destinos vazios de recuperação, com nomes diferentes e outro papel. Use um prefixo e buckets exclusivos para cada ensaio. A validação de destino complementa a separação de credenciais e recursos. Mantenha bancos protegidos fora do cluster descartável, inclusive por túneis locais.

```sh
npm run db:migrate
npm run db:bootstrap
npm run media:prepare
npm run publication:prepare
npm run dev
```

Antes de acionar publicação ou uma mutação de autoridade, disponibilize no Moto o bucket de evidências `<POC_BACKUP_PREFIX>-dev-backup`, separado dos buckets operacionais. A suíte de publicação também exercita `<POC_BACKUP_PREFIX>-hml-backup` no emulador. A suíte de consistência testa a inicialização e deve receber um prefixo de publicação novo, sem rodar `publication:prepare` para esse prefixo. [Publicação e ambiente local](../ADMIN_POC_PUBLICATION_REPORT.md) · [Recuperação e consistência](../ADMIN_POC_CONSISTENCY_FINAL_REPORT.md)

## Configuração e ambientes

| Variável | Uso |
| --- | --- |
| `ADMIN_ENV` | Obrigatória, com valores exatos `dev`, `hml` ou `prd`. DEV usa recursos descartáveis locais. HML e PRD têm destinos e credenciais próprios e não executam operações experimentais. O modo `NODE_ENV=production` do Next.js é usado também em builds DEV. |
| `DATABASE_URL`, `PAYLOAD_SECRET` | Privadas e obrigatórias. URL PostgreSQL com banco explícito e segredo com pelo menos 32 caracteres. DEV exige loopback, nome `ospapas_poc_*`, credenciais explícitas, URL sem opções adicionais e marca confirmada pelo PostgreSQL. HML e PRD usam as bases próprias e dispensam a marca experimental. |
| `DATABASE_MIGRATION_URL` | Privada. Conexão direta do proprietário, exclusiva do comando de migração, com identidade distinta e destino idêntico ao de runtime. |
| `DB_COORDINATION_KEY` | Chave privada separada, 32 bytes em hexadecimal. Instalada pelo migrador e usada pelo coordenador para assinar as escritas protegidas. O usuário SQL de runtime não lê a cópia no banco. |
| `NODE_ENV`, `PORT`, `HOSTNAME` | Configuração de runtime definida pelo Node.js/Next.js. Em execução standalone local, use `HOSTNAME=127.0.0.1` e uma porta disponível. |
| `POC_PREPARE_SCHEMA` | Se a variável legada existir, somente `0` é aceito. Atualização automática e `PAYLOAD_DROP_DATABASE=true` são bloqueadas. O runtime exige histórico completo e estruturas operacionais. |
| `POC_ADMIN_EMAIL`, `POC_ADMIN_PASSWORD` | Conta fictícia inicial, criada por `db:bootstrap` quando ainda não houver usuários. O bootstrap tem uma autorização interna e fica fora do fluxo normal da API. |
| `POC_S3_ENDPOINT`, `POC_S3_BUCKET`, `POC_S3_ACCESS_KEY`, `POC_S3_SECRET_KEY` | Emulador de mídia e destinos de publicação. Endpoint no loopback e credenciais fictícias explícitas. |
| `POC_PUBLIC_ENV`, `POC_PUBLIC_PREFIX`, `POC_PUBLIC_ID_SECRET`, `POC_PUBLIC_PORT` | Namespace simulado, prefixo dos buckets, chave opcional para IDs públicos e porta do consumidor de demonstração. Em DEV, `hml` e `prd` podem designar namespaces no emulador. Nos ambientes protegidos, um namespace divergente é recusado. |
| `POC_PG_CONNECTION_MODE`, `POC_FFMPEG`, `POC_FFPROBE` | Identificação do modo PostgreSQL e caminhos opcionais das ferramentas de mídia. Os caminhos com trava de sessão exigem conexão direta. |
| `POC_BACKUP_ENDPOINT`, `POC_BACKUP_PREFIX`, `POC_BACKUP_ACCESS_KEY`, `POC_BACKUP_SECRET_KEY`, `POC_BACKUP_KEY` | Armazenamento local de recuperação e evidências. Use credenciais distintas da mídia e chave AES-256 fictícia. |
| `POC_RECOVERY_MAINTENANCE`, `POC_RECOVERY_DB_TOOLS`, `POC_RECOVERY_DATABASE_URL` | Backup exige confirmação `1` após pausar escritores. Caminho opcional das ferramentas PostgreSQL e URL do destino vazio, isolado e marcado para restauração. |
| `POC_RECOVERY_INVALID_TEST_URL`, `POC_RECOVERY_JOURNAL_TEST_URL` | Bancos descartáveis separados para os testes de segurança e consistência. |

Para carregar `.env.poc`, o wrapper do Next exige uma única declaração `ADMIN_ENV=dev` no arquivo, mesmo quando a variável ainda estiver ausente no processo. Em HML e PRD, o wrapper usa as variáveis do processo e ignora `.env.poc`. O wrapper descarta URLs das ferramentas de migração, fixtures e destinos de recuperação antes de iniciar o Next. Ao iniciar o standalone diretamente, injete apenas as credenciais do runtime. O wrapper recusa arquivos que o Next carregaria e poderia copiar ao standalone, como `.env` e `.env.production`. Mantenha banco, chaves e credenciais em configuração privada. A superfície pública usa somente o contrato de publicação e seus campos permitidos. Atualização automática de esquema e emuladores permanecem bloqueados fora dos ensaios autorizados. A fundação atual ainda depende de migrações definitivas e adaptadores homologados.

## Migrações e privilégios

A migração inicial, gerada pelo Payload, registra o esquema das coleções e o snapshot do Drizzle. A segunda instala tabelas de auditoria, intenções, efeitos, quarentena, índice parcial e triggers. A terceira aplica ACLs, instala `pgcrypto` e cria as funções de escrita protegida. A quarta exige um testemunho emitido pelo PostgreSQL para armar o efeito de uma intenção observada. Registre futuras migrações na ordem do manifesto e mantenha os snapshots gerados. Execute `db:migrate` em conexão direta, com a aplicação parada durante mudanças de esquema. A conexão única mantém o lock até encerrar. O Payload registra cada versão na mesma transação da migração. Se uma versão falhar, as concluídas permanecem registradas. Corrija a causa e reexecute. A chave é provisionada após as migrações. O runtime só fica pronto após verificar o histórico, as colunas críticas, o índice parcial, as funções e os triggers de segurança, a quarentena e a chave. A verificação de papéis inclui criação na base ou em schemas, ownership e privilégios obtidos por herança, `SET ROLE` ou administração de associações.

| Identidade | Permissões efetivas |
| --- | --- |
| Proprietário de migração | DDL e manutenção na sua base. Instala `pgcrypto`, concede direitos definidos nas migrações e provisiona a chave fora do histórico de migrações. Provisionamento dos papéis pertence ao administrador SQL. |
| Runtime | CRUD necessário às coleções e relações, com remoção vetada para registros de autoridade. Auditoria com leitura e acréscimo. Histórico de migrações, guarda de quarentena, intenções e efeitos em leitura. Sem criação de tabelas, TEMP, administração de papéis ou escrita direta nas estruturas de coordenação. |
| Coordenador no processo de aplicação | Emite provas HMAC para registro, observação, efeito vinculado à transação e conclusão. Funções SQL de escopo fixo verificam a assinatura; o trigger continua exigindo UUID, entidade, linha e transação. O PostgreSQL emite um testemunho para a intenção pendente já observada, vinculado à operação, ao alvo e à transação. A própria transação valida esse testemunho antes de armar o efeito. O coordenador continua responsável pela verificação externa do manifesto e do recibo. |
| Recuperação | Proprietário apenas do destino isolado. Restaura o dump sem ACLs da origem e mantém a guarda de quarentena. Não possui acesso privilegiado à origem. |

O backup usa uma função que obtém apenas as travas `SHARE` já usadas pelo protocolo. O dump exclui sessões, o valor da guarda e o schema privado da chave. A restauração mantém fila e conteúdo em quarentena. A promoção de uma cópia, incluindo aplicação das ACLs, chave nova e homologação das evidências de revogação, exige procedimento separado. Preserve o dump anterior a cada implantação. Uma reversão de esquema ou dados exige validação em restauração isolada e decisão explícita.

A base previamente preparada pela PoC permanece preservada. O comando recusa objetos de aplicação sem histórico e qualquer histórico fora da sequência conhecida, inclusive o registro automático legado. Para adotar dados experimentais, mantenha a origem intacta, migre uma base vazia à parte e prepare uma transferência verificável de dados e relações. Esta etapa não registra baseline de bancos antigos. Importação do acervo, equivalência de esquemas e promoção de backups históricos seguem pendentes.

Credenciais SQL isoladas não fornecem as chaves nem autorizam escritas protegidas. O testemunho usa uma chave gerada no PostgreSQL e ausente do dump. O comprometimento integral do coordenador permite assinar solicitações e afirmar observações externas falsas. A verificação SQL preserva os vínculos e as transições que consegue comprovar localmente. A confiança no coordenador, no proprietário do banco e nas evidências externas permanece.

A auditoria impede alterações, exclusões e `TRUNCATE` pelo runtime, com ACLs e trigger de acréscimo. O papel mantém `INSERT` porque os triggers de mutação executam com a identidade do chamador e os fluxos de recusa e recuperação registram eventos diretamente. Uma credencial SQL de runtime comprometida pode acrescentar registros falsos. Restringir colunas isoladamente afetaria os eventos dos triggers e não provaria autoria. Caso seja exigida autenticidade, separar a escrita de eventos por contexto e usar um destino independente ou atestação fora do papel de runtime.

Homologue no Neon a extensão, a separação dos papéis, o acesso direto, IAM e políticas de log que protejam credenciais e provas. O comando atual aplica migrações somente em DEV descartável.

## Identidade e organização na Etapa 04C.02

`users` mantém autenticação e sessões existentes, com nome de exibição editável pelo titular. O servidor grava `criadoPor` e `ultimoAcessoEm`. Contas anteriores e o bootstrap DEV podem ter metadados desconhecidos. O bootstrap fictício permanece restrito a DEV. Convite, recuperação por e-mail e MFA seguem na Etapa 05.

`regionais` passa a ter quatro classificações, página própria independente, referência histórica, representantes textuais ordenados, par de coordenadas e alt contextual da capa. O link do WhatsApp é derivado em leitura. O slug existente permanece estável. Somente o Geral modifica classificação e página própria. A Etapa 04C.03 implementa o vínculo persistido de representante com membro da mesma unidade e preserva referências textuais.

As migrações `20261201_130211_tipos_unidade` e `20261201_130212_organizacao` acrescentam os tipos e depois os campos, o índice único parcial da Sede Nacional e a chave estrangeira de elegibilidade. Preservam IDs e atribuições compatíveis e mantêm página própria nos tipos existentes. Dados organizacionais incompatíveis devem ser tratados explicitamente antes da migração. Novas colunas seguem os privilégios das tabelas existentes. A prontidão exige as novas estruturas e a auditoria registra identidade, classificação, página própria, representações e atribuições por meio da lista de campos permitidos. A autenticidade de novos registros inseridos pelo runtime continua sujeita às ressalvas acima. Para voltar à 04B, restaure o backup anterior em ambiente isolado, confira os dados e siga o procedimento de recuperação com revisão humana.

A revisão da Etapa 04C.02 adiciona a migração `20261201_130213_autoridade_midias`. A coluna privada `operador_processamento` registra a conta responsável pelo envio, por uma nova tentativa ou por extração de pôster. Um primeiro trabalho legado ainda sem tentativa pode usar a autoria conhecida do envio. Trabalhos legados com tentativas anteriores e sem solicitante registrado exigem uma nova tentativa autorizada. A prontidão verifica a composição, os predicados e as expressões das restrições de elegibilidade e escopo. A homologação em Neon e AWS continua pendente.

A elegibilidade administrativa limita a lotação de contas Regionais. A mídia pertence ao âmbito nacional ou à sua unidade, e o Geral pode processar mídia privada de uma Subsede Representativa ativa. O worker verifica a unidade ativa, quando aplicável, e a autoridade vigente de quem solicitou o processamento. Antes de confirmar o derivado, bloqueia as linhas da conta e da unidade, revalida a titularidade e respeita suspensões do protocolo. Em uma recusa confirmada, o worker tenta remover os derivados ainda privados e sem referência confirmada. A fila pode retomar após reativação, e um operador com acesso vigente pode assumir por nova tentativa quando a autoridade anterior for perdida.

A fila e o worker validam as exigências de página própria. O alt contextual integra a seleção da publicação e substitui na projeção o alt padrão de uma capa já aprovada. Unidades sem página própria podem ser editadas, mas a nova projeção é recusada até evolução coordenada do contrato v1 e do consumidor. Artefatos existentes permanecem disponíveis. A configuração de página própria não altera rotas do site.

Na validação local após a revisão de 04C.02, passaram os 98 testes das suítes de configuração (8), acesso (19), banco (13), mídia (18), publicação (19), segurança (12) e consistência (9), sem testes reprovados ou não executados. Os novos casos verificaram oito definições SQL incompatíveis e a retomada do runtime após cada restauração, o processamento de mídia de Subsede Representativa pelo Geral, a perda de autoridade durante o processamento, a nova autorização para trabalhos legados sem autoria confirmada e os requisitos de capa e texto alternativo até a ativação. Inclui migração em banco vazio e em base 04B com dados, corrida entre atribuição e reclassificação, perda e retomada de acesso, preservação da release e restauração em quarentena. Passaram também tipagem, lint, build sem banco operacional e `git diff --check`. Custo incremental de infraestrutura de R$ 0,00.

## Membros e Diretoria na Etapa 04C.03

A migração `20261201_130214_pessoas` cria `patentes`, acrescenta campos a `membros` e `diretoria` e migra referências textuais para a composição ordenada de representantes. As sete migrações anteriores permanecem intactas. Os cinco registros iniciais são Nômade, Cardeal, Bispo, Bispa e Padre. Apenas correspondências inequívocas de nome ou código convertem a patente textual. `patenteLegada`, IDs, vínculos e JSON original de representação são preservados. Cadastros antigos sem cargo, foto, ordem ou patente não recebem valores inventados. Para reversão, restaure uma cópia anterior em ambiente isolado e revise o procedimento de recuperação.

A API administrativa permite ao Geral usar `reaproveitarMembro` na criação ou atualização da Diretoria para copiar os dados atuais e registrar a origem. O vínculo se mantém mesmo após transferência ou desativação do membro. O rascunho da Diretoria admite foto nacional pronta e autorizada, com aprovação editorial e alt pendentes. A publicação exige aprovação editorial e alt descritivo e válido. O reaproveitamento de foto regional permanece bloqueado até atender ao critério de aceite obrigatório da Etapa 04C.05, que exige referência nacional protegida e revogação global em todas as utilizações. Uma transferência exige resolver referências de representação e remover ou substituir a foto incompatível. A composição de representantes aceita membro da mesma unidade ou referência textual. O vínculo de membro inativo é preservado e precisa ser regularizado antes de nova publicação da unidade.

O contrato v1 permanece compatível com a leitura, a retirada, a restauração autorizada e a revogação de releases anteriores. A fila bloqueia novas projeções de membros e diretores devido aos campos obrigatórios que o contrato atual não carrega. Os validadores administrativos verificam fotografia, titularidade, aprovação e texto alternativo antes da recusa por incompatibilidade. A prontidão verifica o catálogo, as chaves e os triggers críticos. A ressalva de autenticidade de novos registros de auditoria e a homologação de Neon e AWS permanecem pendentes. A migração `20261201_130215_auditoria_pessoas` acrescenta `titulo` e `alt_no_uso` em membros e `nome_publico` e `alt_no_uso` na Diretoria aos valores anteriores e novos. Os triggers preservam a lista restrita dos demais campos, autoria, correlação, escopo regional e proteção append-only. Os eventos anteriores permanecem como foram registrados.

A validação local após a revisão da Etapa 04C.03 teve 107 testes aprovados, 0 reprovados e 0 não executados. Configuração (8), acesso (21), banco (15), mídia (18), publicação (23), segurança (13) e consistência (9). As suítes usaram PostgreSQL descartável e Moto. Passaram typecheck, lint, build sem banco operacional e `git diff --check`. As suítes usam Agenda e Eventos para exercitar novas ativações v1 e suas barreiras de autorização e concorrência. Fixtures isoladas acrescentam membros e diretores a releases legadas com fotografia nacional. A API e o worker verificam leitura, retirada autorizada de registros inativos, restauração elegível, revogação de conteúdo e mídia, recusa de restauração após revogação e preservação da última release segura. Os mesmos artefatos legados passam pelos ensaios de backup, quarentena e consistência do diário. Custo incremental de infraestrutura de R$ 0,00.

## Agenda, Eventos e Filantropia na Etapa 04C.04

A migração `20261201_130216_atividades` preserva as nove migrações anteriores, os IDs, as versões de Agenda, as referências a mídias, inclusive `videoMidia`, e as cinco patentes. Inicializa apenas nove categorias de atividades inicialmente aplicáveis a Agenda e Eventos e doze tipos opcionais de Filantropia. O Geral administra os catálogos. Regional consulta as categorias. Códigos são permanentes e a inativação preserva vínculos históricos. A migração recusa vínculos legados de Agenda e Eventos duplicados ou entre âmbitos. Para resolver, revisar os registros com o Geral e preparar uma correção explícita em cópia verificada. A reversão exige recuperação do backup da 04C.03. A prontidão verifica tipos, chaves, triggers e privilégios.

O campo `periodo` usa limites `inicio` e `fim` com ano e, quando conhecidos, mês e dia. Só Agenda aceita `{ "indefinido": true }` com `previsao` opcional de ano ou mês e ano. `horario` é civil em `HH:mm`. Nenhuma data foi inferida na migração. As situações de Agenda são independentes da aprovação editorial. Eventos podem existir sem compromisso ou usar `reaproveitarCompromisso` na criação, com categoria compatível, validação de mídia e no máximo um evento por compromisso no mesmo âmbito. O novo evento guarda dados próprios.

Somente o Geral administra Filantropia. Uma única coleção guarda as classificações explícitas Recente e Histórica. Beneficiários diretos e público atendido pela instituição são números distintos e opcionais. Para verificar indicadores, enviar `confirmacao.verificar=true` com referência opaca em `confirmacao.evidencia`. Alterar ou remover um valor limpa a confirmação vigente, inclusive quando o valor anterior é reinserido. A nova verificação explícita pode ocorrer na mesma gravação. Para cada item de galeria, `divulgacao` identifica situação, finalidade, verificador, data e evidência. Para autorizar o uso, salvar a ação e verificar o item com situação `autorizada`, finalidade `site_institucional`, referência opaca de evidência e `verificar=true`. Trocar mídia, pôster explícito, finalidade ou contexto limpa a autorização vigente. O contexto é determinado pela ação, pela unidade e pela indicação de responsabilidade regional. Alterações editoriais que preservam sua vinculação mantêm a autorização. Na 04C.05.01, a validação de Filantropia confere o UUID técnico e a geração monotônica da mídia e do pôster. Mudar e restaurar metadados no PostgreSQL não reativa a verificação anterior, mesmo sem salvar a galeria.

A migração `20261202_130217_auditoria_atividades` amplia a trilha com valores editoriais anteriores e novos e identidade dos itens de galeria. Registra remoção ou alteração da verificação e mudanças de situação sem guardar referências de evidência, assinaturas ou valores de links externos e de mapa. URLs sem credenciais explícitas ainda podem conter caminhos privados ou parâmetros assinados. A autenticidade de novos registros inseridos pelo runtime permanece sujeita à ressalva existente.

O endpoint autenticado `POST /api/<coleção>/<id>/validar-publicacao` avalia Agenda, Eventos e Filantropia e informa a indisponibilidade da projeção. A aprovação editorial da Agenda também aplica o validador. O v1 bloqueia novas projeções dessas atividades e preserva leitura, retirada, restauração e revogação de releases existentes. Ativações reais de Sedes exercitam autorização, concorrência, CAS e reconciliação. Fixtures isoladas de Agenda e Eventos usam manifestos e arquivos com hashes reais e passam por leitura, retirada, restauração, revogação e recuperação. O teste de perda de aprovação e de derivado na ativação usa capa de Sede. A validade de pôsteres e a integridade de mídia legada são cobertas nos testes de mídia e de leitura e recuperação de releases.

A 04C.05 precisa homologar a retenção de evidências e versões, a vinculação durável por uso, a revogação por uso e global em releases retidas e o reaproveitamento protegido de mídias regionais pela Diretoria. O RF-03 segue parcial. A publicação definitiva depende da evolução coordenada do produtor e do consumidor.

A trilha registra operações e o backup permite recuperação operacional. O versionamento editorial individual de Eventos e Filantropia, com restauração autorizada de revisões, é requisito obrigatório da etapa de Auditoria e homologação. A 04C.06 deve verificar suas dependências e pendências. RF-11 e RF-12 permanecem parciais. A homologação em Neon e AWS permanece pendente. Custo incremental previsto de R$ 0,00.

Após a revisão, a validação local da 04C.04 teve **120 testes aprovados, 0 reprovados e 0 não executados**. Configuração (9), precisão temporal (3), acesso (27), banco (17), mídia (18), publicação (24), segurança (13) e consistência (9). Passaram typecheck, lint, build sem banco operacional e `git diff --check`. Os ensaios usaram PostgreSQL local descartável e Moto.

## Fundação das versões de mídia na Etapa 04C.05.01

A migração `20261202_130218_versoes_midias` preserva as onze anteriores e todos os IDs e UUIDs. `midias_versoes` registra UUID, sequência, predecessor, arquivos com SHA-256 e tamanho, metadados e autoria. `midias.versao_atual` só pode mudar por confirmação transacional. O papel do runtime não altera ou exclui versões e não atribui a geração. A verificação de prontidão confere as chaves e proteções. A aplicação mantém separados confirmação técnica, aprovação editorial e autorização de divulgação.

O worker verifica o original e os derivados armazenados e confirma a versão com a tentativa e a autoridade vigentes. Selecionar ou extrair outro pôster pode reutilizar arquivos confirmados do mesmo vídeo. A limpeza de tentativa vencida consulta as versões antes de apagar seus próprios derivados. Objetos de versões confirmadas entram no inventário de backup e são verificados durante a recuperação. A publicação v1 verifica o derivado pelo hash e mantém os artefatos legados.

Depois de migrar e conferir o ambiente descartável, o Geral pode enviar `POST /api/midias/<uuid>/reconciliar-versao` sem corpo para mídias prontas legadas. O endpoint verifica o original no armazenamento pelo digest e tamanho legados, valida formato e metadados dos derivados e exige conciliar primeiro a imagem de um pôster personalizado. Mídias incompletas ou objetos incompatíveis ficam sem versão. A API `GET /api/midias/<uuid>/versao-atual` retorna somente o identificador no âmbito autorizado. Autorizações legadas de Filantropia exigem nova verificação, pois o vínculo anterior não identifica inequivocamente versão e geração. A reversão requer backup verificado anterior à migração.

A geração acompanha as mudanças técnicas e de aprovação registradas no PostgreSQL. Alterações fora do runtime no armazenamento não geram automaticamente eventos no banco. A confirmação, a publicação e o backup conferem bytes por digest, sob a premissa de chaves privadas imutáveis. O banco verifica escopo, estado e metadados, enquanto a verificação física é feita pelo coordenador da aplicação. Permanece a ressalva sobre a autenticidade de eventos de auditoria gerados com credenciais do runtime. A autorização e revogação completas por uso, a retenção e a referência nacional protegida permanecem nas próximas entregas. Custo incremental previsto de R$ 0,00.

Os ensaios da 04C.05.01 passaram em PostgreSQL local descartável e Moto. Foram **125 testes aprovados, 0 reprovados e 0 não executados**. Configuração (9), precisão temporal (3), banco (18), acesso (27), mídia (22), publicação (24), segurança (13) e consistência (9). Os casos novos cobrem conciliação legada, imutabilidade e privilégios, corrupção antes da confirmação, rollback da troca de versão, recusa de tentativa antiga, processamento concorrente e restauração de metadados de mídia e pôster sem reativar a autorização. Typecheck, lint, build com banco indisponível e `git diff --check` passaram.

## Comandos e testes

| Comando `npm run` | Finalidade |
| --- | --- |
| `dev`, `build` | Servidor administrativo local e build standalone. |
| `db:migrate`, `db:bootstrap`, `db:prepare` | Migrar um banco marcado, criar a primeira conta fictícia e executar as duas etapas em sequência, respectivamente. |
| `media:prepare`, `publication:prepare` | Preparar mídia local e manifesto do namespace de teste. |
| `media:worker`, `publication:worker`, `publication:demo` | Processamento local de mídia, publicação e consumidor experimental. `media:worker -- --loop` inicia o consumidor de mídia contínuo para o ensaio. |
| `security:reconcile -- <uuid>` | Inspecionar e reconciliar uma mutação de segurança pendente no ensaio. |
| `recovery -- backup`, `recovery -- restore <id> <namespace> <rotulo>` | Backup cifrado e restauração experimental em quarentena. Consultar o relatório antes de operar. |
| `typecheck`, `lint`, `test:config` | Tipagem, lint e validações específicas de configuração e bloqueio dos caminhos experimentais. |
| `node --test tests/temporal.test.ts` | Validação unitária de precisão, formatação, ordenação e consultas civis por mês. |
| `test:database` | Testes do migrador e dos privilégios. Use as bases marcadas e vazias `ospapas_poc_database`, `ospapas_poc_failure`, `ospapas_poc_legacy`, `ospapas_poc_upgrade`, `ospapas_poc_upgrade_pessoas`, `ospapas_poc_upgrade_atividades` e `ospapas_poc_upgrade_midias` com os mesmos papéis. Configure URLs para a primeira base e informe `POC_DATABASE_ADMIN_URL` somente ao teste de papéis, com uma identidade administrativa do cluster descartável capaz de montar e remover concessões de teste. |
| `test:integration`, `test:media`, `test:publication`, `test:security`, `test:consistency` | Regressão de acesso, mídia, publicação, segurança e consistência. Execute após `build`, com bases descartáveis, prefixos novos e destinos de recuperação preparados conforme cada suíte. |

A suíte de acesso alterna temporariamente a marca do banco descartável para verificar a recusa do runtime sobre um esquema preenchido. Informe a URL do proprietário em `DATABASE_MIGRATION_URL` apenas ao executor de testes.

As suítes de mídia e publicação injetam escritas legadas por `POC_FIXTURE_DATABASE_URL`, com login distinto no mesmo banco descartável. Somente no cluster descartável, o administrador concede a esse papel de teste os direitos do grupo de runtime e `SET` sobre `session_replication_role`. O papel da aplicação não recebe essa permissão. Os testes de desconexão usam o direito do papel normal de encerrar suas próprias sessões.

Para iniciar o standalone, disponibilize `.next/static` em `.next/standalone/.next/static` e execute `node .next/standalone/server.js`, passando a configuração DEV pelo processo. Antes de distribuir um artefato, verifique a ausência de arquivos `.env*` e dos valores de configuração privada nele. O build local pode usar uma URL DEV válida sem banco disponível. `/healthz` indica que o processo responde, inclusive quando a conexão é recusada. Valide também a rota administrativa com o banco marcado. [Empacotamento e ensaios](../ADMIN_POC_REPORT.md)

## Próximas atividades da fundação

Permanecem pendentes as migrações definitivas, a modelagem completa do MVP, a configuração final de autenticação e credenciais e a homologação de runtime Linux Arm64, AWS, Neon e separação de privilégios. A entrega pública, a revogação na borda, a recuperação sob falhas reais e o custo total ainda precisam das evidências e aprovações definidas na arquitetura. A fundação local usa recursos já previstos e tem custo incremental de infraestrutura previsto de R$ 0,00. [Critérios de produção](../ADMIN_ARCHITECTURE.md) · [FinOps](../ADMIN_COST_ESTIMATE.md)
