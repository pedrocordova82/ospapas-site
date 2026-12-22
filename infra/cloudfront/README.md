# Correção 02A.02 — Roteamento no CloudFront

## Arquitetura e candidato

A função candidata substitui, após aprovação futura, o código de `redirect-www-to-apex-mcospapas` na associação Viewer request do behavior Default (*). O site continua em exportação estática Next.js, com origem S3, Default root object e política de cache existentes. A correção não precisa de um novo behavior, serviço ou dependência de produção.

O comportamento LIVE relatado pela auditoria responde com 301 de `www` para o domínio principal usando apenas `request.uri`. Segundo o relato, descarta a consulta e encaminha URLs do domínio principal sem converter as rotas amigáveis. Não foi encontrado código-fonte LIVE integral versionado nem relatório de homologação anexado a esta tarefa. A auditoria forneceu o ETag `ETVPDKIKX0DER` e o SHA-256 `ea61ee11946401299796664a2ed2ec3d2d15b2972a5862ef3a5c8a857ada7711`. A conferência dos bytes LIVE está pendente.

O [JavaScript candidato](redirect-www-to-apex-mcospapas.js) pode ser usado diretamente pelo Work:

- Tamanho de **3.893 bytes**.
- SHA-256 `8220b9c96ab00dca81a03b4bc4a46a4c01c4383447b9d14fdbf91f45be990414`.
- Sintaxe ECMAScript 5 e APIs documentadas de strings, arrays, objetos e `encodeURIComponent`. O código não usa módulos, rede, filesystem, temporizadores ou logs. CloudFront Functions limita o código a 10 KB e a memória a 2 MB. A métrica **Compute utilization** de 0 a 100 deve ser lida junto com os erros e a saída da função em DEVELOPMENT. [Runtime 2.0](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-javascript-runtime-20.html) · [Restrições](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-function-restrictions.html) · [Cotas](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html)

## Otimização consolidada após o PR #44

O pacote externo `02A02-regressao-consolidada-pr44.zip` contém as evidências de 18 e 21/12/2026 para o [PR #44](https://github.com/pedrocordova82/ospapas-site/pull/44), merge `0c62c24`. O manifesto validou 330 arquivos. A revisão anterior tem 3.932 bytes e SHA-256 `bf204e4304eff46a35547569ef7735626a317334f93a188914d65bdfea57f79c`.

O comparador v4 aplicado às 160 respostas individuais confirmou 153 aprovações, sete erros de execução e zero pendências. A média foi 31,54375%, a mediana 12% e o máximo 100%. Dos 46 casos acima de 50%, 12 chegaram a 80% ou mais. Três erros ocorreram até 50%, elevando a união a 49 casos. O relato externo registra preservação de LIVE e DEVELOPMENT. Esta etapa foi inteiramente local.

### Diagnóstico e comparação com a revisão anterior

As sete respostas contêm `RangeError: Instruction limit exceeded` e saída vazia `{}`. A instrumentação local identifica trabalho repetido. As respostas não atribuem o erro a uma instrução específica.

| Evento | Compute anterior | Iterações anteriores | Iterações novas |
| --- | ---: | ---: | ---: |
| utf8-muitos-nomes | 80% | 1.232 | 400 |
| utf8-muitos-valores | 76% | 783 | 501 |
| utf8-consulta-caminho | 71% | 1.334 | 1 |
| utf8-consulta-multibyte | 60% | 2.734 | 1 |
| utf8-consulta-escapes | 48% | 2.734 | 1 |
| utf8-consulta-mais | 47% | 8.134 | 1 |
| utf8-consulta-reservados | 40% | 2.734 | 1 |

`medir.cjs` soma entradas em laços JavaScript de caminho e consulta e callbacks por nome e valor. As chamadas auxiliares são contadas à parte. A auditoria executa as duas versões com e sem instrumentação e exige saídas idênticas. Essas contagens excluem as instruções de cada corpo, o trabalho nativo, alocações e coleta de lixo. Elas não medem a redução de tempo ou de Compute utilization na AWS.

1. **Muitos campos.** Antes, cada chave acionava um callback, cada valor outro callback e cada componente uma função de codificação. Valores simples ainda criavam um array temporário. Agora há iteração direta sobre chaves próprias e um segundo laço apenas em multiValue. O prefixo do grupo é reutilizado. A ordem interna e os valores vazios permanecem intactos.
2. **Consultas densas.** Antes, o laço examinava cada sinal percentual emitido por encodeURIComponent, inclusive os criados para caracteres reservados e Unicode. Agora cada nome e valor é codificado separadamente antes de juntar os pares. O tratamento de escapes é feito uma vez na consulta inteira. A ordem é importante. Primeiro split/join restaura + a partir de %2B, enquanto um %2B recebido continua protegido como %252B.
3. **Percentuais.** Se houver %25, os fragmentos são reunidos temporariamente com o prefixo de escape JSON `\u00`. Como os componentes já estão codificados, aspas, controles e barras invertidas literais não entram nessa string. Cada prefixo exige exatamente dois dígitos hexadecimais, inclusive para %FF. Os separadores = e & impedem que uma validação atravesse campos. JSON.parse valida a sintaxe em lote e seu resultado é descartado. Somente SyntaxError aciona a inspeção dos fragmentos para manter %25 nos percentuais malformados. Nenhum byte decodificado entra em Location.
4. **Caminhos.** Uma única classe de caracteres ES5.1, sem quantificadores, captura, flag global ou chamada em laço, busca controles ASCII, DEL e barra invertida na cópia de inspeção. Substitui até 32 buscas de controles e duas de DEL e barra invertida. A validação de travessia, de barras duplicadas e codificadas e a política UTF-8 estrita do PR #44 permanecem. A consulta continua aceitando %FF, enquanto URIError no caminho devolve a requisição intacta antes de serializar.

O módulo nativo querystring exigiria adaptar os objetos value/multiValue. Seu escape padrão não garante a preservação textual de + e %HH. Em uma comparação ilustrativa em Node, stringify de tag com a+b e %FF produziu a%2Bb e %25FF. A implementação da AWS ainda precisaria de homologação própria. Optou-se pelas operações ES5.1 sem imports, dependências ou nova infraestrutura.

### Complexidade, limites e medições

O processamento permanece linear no tamanho do caminho, dos campos e da saída expandida pelo número de ocorrências de cada nome. A memória auxiliar também é linear. O caminho comum usa operações nativas em lote. A consulta malformada pode voltar a percorrer todos os percentuais protegidos, mesmo com um único erro no fim. Nos novos casos com 2.700 percentuais crus e com escape inválido final, houve respectivamente 2.701 e 2.692 iterações totais. A expansão intermediária de 8.100 sinais + para 24.300 caracteres, os arrays do split e a string de inspeção JSON também têm custo. A classe de caracteres é simples, mas depende do motor de regex da AWS. Medir todos esses casos antes de aprovar.

- **Tempo e instruções.** Compute utilization é o percentual do orçamento de tempo. O runtime pode esgotar o limite de instruções com tempo restante. A quantidade de laços locais não inclui o custo interno de indexOf, regex, split, join, JSON.parse ou codificação. Nenhum percentual novo foi estimado a partir do Node.
- **Memória e código.** As cotas são 2 MB de memória e 10 KB de código. A memória real depende das representações internas do runtime. O tamanho do arquivo não determina o pico de memória.
- **URLs.** O teto de 8.192 bytes é distinto do comprimento UTF-16 em JavaScript e do tamanho do JSON de TestFunction. A reconstrução conservadora considera esquema, host, URI e consulta serializada. No ZIP, `resultados/urls-e-aws-v4.csv` também mostra a estimativa ASCII após escape de Unicode. O maior JSON tem 8.999 bytes e a maior URL estimada tem 8.191. Por exemplo, unicode-longo tem 1.589 unidades UTF-16, 2.629 bytes em UTF-8 e 6.789 bytes na representação percentual.
- **Realismo dos eventos.** Os sete casos reprovados cabem numericamente na cota. Muitos nomes e valores são plausíveis. Um & literal no valor exigiria %26 na URL. Caracteres Unicode podem chegar já escapados. Host duplicado, controles crus, escapes malformados, travessia e bytes fora de UTF-8 podem ser rejeitados ou normalizados antes do handler. A reconstrução não recupera a URL original de um evento estruturado. Preservamos todos os casos sintéticos para aferir segurança e limites, sem tratá-los como evidência HTTP ponta a ponta.
- **Variação temporal.** Os diagnósticos anteriores registraram apex-desconhecida de 7% para 68%, apex-filantropia-barra de 6% para 57%, apex-html de 6% para 64%, apex-raiz de 7% para 55% e www-head de 8% para 60%. Os quatro primeiros ignoram o processamento de www. A amostra única por cenário, em datas distintas, não isola variação do ambiente, inicialização, entradas, custo nativo ou efeito da revisão. Repetir com revisão fixa, conservar os extremos e não atribuir ganhos aos caminhos que não mudaram.

Se o orçamento real continuar incompatível com o contrato, separar a decisão de domínio canônico da reescrita estática é uma opção para revisão humana. Um redirecionador que receba a consulta bruta poderia evitar a reconstrução, mas exigiria avaliar custos, TLS, cache, origem e equivalência de segurança. Não houve mudança de arquitetura, limites artificiais ou flexibilização do contrato.

## Histórico da política UTF-8

O PR #43 esgotou instruções ao tratar 2.700 escapes %FF no caminho. O PR #44 retirou a varredura alternativa em caso de URIError. Somente bytes-fora-utf8 e escapes-literais mudaram de 301 para requisição intacta naquela revisão. O pacote mantém as 133 expectativas históricas v3 e as 160 vigentes v4 em `anterior/resultados/`. A otimização atual preserva integralmente a v4, inclusive a distinção entre caminho e consulta. O comportamento de redirecionamento não autoriza nem bloqueia acesso ao S3.

## Histórico do segundo ajuste

O pacote de 17/12/2026 do [PR #42](https://github.com/pedrocordova82/ospapas-site/pull/42) registrou 86/87 aprovações. Em `caminho-extenso`, uma travessia ao fim de 7.008 bytes causou limite de instruções com 18% de utilização. O PR #43 substituiu a varredura por caractere por buscas nativas. Esse cenário passou no diagnóstico consolidado do PR #44 e continua prioritário.

## Histórico de regressões no runtime cloudfront-js-2.0

O pacote de evidências `02A02-regressoes-codex.zip` contém os dois eventos, respostas e resultados esperados do candidato do [PR #41](https://github.com/pedrocordova82/ospapas-site/pull/41) (2.278 bytes, SHA-256 `32d28bdbf5fd28235eb531dbcfc3db05447e0bc268685f66dc999eb21cde1e45`). Segundo o relato da homologação externa em DEVELOPMENT, o comparador marcou 80 de 82 casos como aprovados. A utilização variou de 6% a 28%, com média de 7,52% e mediana de 7%. LIVE foi preservada e os 11 testes HTTP passaram antes e depois. Essas medições pertencem exclusivamente à versão anterior.

- **www-parametros** houve um falso negativo com 14% de utilização. A AWS retornou 301 para `https://mcospapas.com.br/filantropia?tag=papas&tag=&tag=bras%C3%ADlia&utm_medium=social&busca=a+b%2Bc%26d%3De&origem=instagram`. O esperado colocava `origem` no início. O comparador local agora compara o destino exato e um mapa de nomes crus para listas ordenadas de valores crus, sem decodificar nem ordenar a saída da função. Os testes negativos cobrem perda, duplicação, troca de valores, escapes e destino. O comparador externo v2 foi ajustado na segunda homologação.
- **64-parametros** houve erro real com 28% de utilização, `FunctionOutput` igual a `{}` e `RangeError: Regex execute instruction limit exceeded`. O evento tem 64 nomes distintos e 64 valores. A versão antiga executava um replace global por nome e valor, totalizando 128 chamadas além das regex do caminho. O erro não traz a posição da falha. A repetição é a hipótese principal, e o percentual de computação isolado não permite descartar esse limite.

O PR #42 eliminou as regex e preservou a ordem dos valores repetidos. Após `encodeURIComponent`, uma varredura com `indexOf` avança entre escapes, restaura `%2B` gerado para o sinal literal e desfaz `%25` apenas antes de dois hexadecimais.

## Redirecionamento e reescrita

Somente o Host `www.mcospapas.com.br` recebe o 301, com destino formado pelo domínio fixo `https://mcospapas.com.br`, pelo caminho e pela consulta. A comparação aceita variações de caixa do nome DNS. Host repetido ou com porta, sufixo, ponto final ou caracteres extras segue sem intervenção. Caminhos ambíguos, como barras duplicadas, barras invertidas, segmentos de travessia, controles e sequências percentuais inválidas, também seguem sem redirecionamento. O destino conserva o caminho que o CloudFront entrega ao handler.

A consulta é serializada a partir das propriedades próprias de `request.querystring`. Em campos repetidos, `multiValue` já inclui o primeiro valor, portanto o campo `value` do nível externo é omitido nesses casos. Escapes válidos `%HH` mantêm os mesmos bytes textuais, caracteres crus são codificados em UTF-8 quando necessário e `+` já presente no evento é mantido. Um sinal de mais literal enviado como `%2B` permanece `%2B`. Valores vazios são emitidos como `nome=`. A estrutura agrupa nomes iguais e não registra a ordem original entre grupos, a diferença textual entre `nome` e `nome=` ou um `?` vazio. A função preserva os valores representados pelo evento, sem garantir identidade textual da URL recebida antes do processamento pelo CloudFront. [Estrutura do evento](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-event-structure.html)

Apenas no domínio principal e somente para rotas conhecidas, o handler altera internamente `request.uri` para o arquivo `.html`. Método, cabeçalhos, cookies, query string e `Range` permanecem no mesmo objeto. A raiz segue para o Default root object. URLs explícitas de arquivos, rotas desconhecidas, `/_next/`, a chave `media-publica` e seu prefixo passam sem reescrita. O caminho público no navegador permanece amigável.

## Exportações e rotas

As exportações independentes de `main` em `dd77b27af003b2271d4036f220ffb1360c5ce7ea` e `desenvolvimento` em `39e856d39d52066c30576d940ec345bb420e90ff` produziram as mesmas 16 páginas HTML públicas e 529 arquivos em cada exportação. `404.html` e `_not-found.html` são páginas de erro e ficam fora da lista. A raiz `/` usa `index.html` e permanece fora das reescritas.

| Rota amigável | Arquivo em ambas as exportações |
| --- | --- |
| `/agenda` | `agenda.html` |
| `/diretoria` | `diretoria.html` |
| `/eventos` | `eventos.html` |
| `/eventos/encontro-nacional` | `eventos/encontro-nacional.html` |
| `/faca-parte` | `faca-parte.html` |
| `/filantropia` | `filantropia.html` |
| `/quem-somos` | `quem-somos.html` |
| `/sedes` | `sedes.html` |
| `/sedes/brasilia` | `sedes/brasilia.html` |
| `/sedes/para` | `sedes/para.html` |
| `/sedes/rio-de-janeiro` | `sedes/rio-de-janeiro.html` |
| `/sedes/sao-luis` | `sedes/sao-luis.html` |
| `/sedes/sao-miguel-do-oeste` | `sedes/sao-miguel-do-oeste.html` |
| `/sedes/tome-acu` | `sedes/tome-acu.html` |
| `/sobre` | `sobre.html` |

Cada rota aceita também uma barra final. Ao alterar páginas, gere as duas exportações, revise a lista `PUBLIC_ROUTES` e execute a verificação de compatibilidade. Só inclua uma rota se o arquivo alvo estiver na exportação de produção. Para uma nova página, publique primeiro seu arquivo estático pelo fluxo autorizado e confirme a existência dele antes de promover a função atualizada.

## Testes e limites da validação

Execute da raiz do repositório:

```sh
node --test infra/cloudfront/*.test.cjs
CLOUDFRONT_PR42=/caminho/pacote-v2-extraido \
  CLOUDFRONT_PR43=/caminho/pacote-v3-extraido \
  CLOUDFRONT_PR44=/caminho/pacote-v4-extraido \
  CLOUDFRONT_EXPORT_MAIN=/caminho/main/web/out \
  CLOUDFRONT_EXPORT_DEV=/caminho/desenvolvimento/web/out \
  node --test infra/cloudfront/*.test.cjs
```

O primeiro comando roda as suítes locais e ignora o teste de exportações. O segundo inclui os dois diretórios de exportação e pacotes extraídos. Valide os manifestos antes de executar. Sem as variáveis de cada pacote, os testes externos correspondentes não são registrados.

| Validação local | Resultado |
| --- | --- |
| Suíte original com exportações | 155 aprovados |
| Eventos definidos em casos-caminhos.cjs | 73 anteriores e 4 novos aprovados |
| Bytes isolados, exceções e retorno antes da consulta | 3 aprovados |
| Matriz v2 inalterada | 87 aprovados |
| Matriz v3 revisada e comparação histórica com PR #43 | 133 aprovados |
| Diferenciais contra PR #42 e PR #43 | 2 aprovados |
| Matriz v4 original e diferencial com PR #44 | 160 eventos e 1 teste com 4.096 combinações aprovados |
| Total Node, incluindo cobertura sobreposta | 618 aprovados, zero falhas e zero ignorados |

A comparação contra o PR #44 exige igualdade estrita inclusive em Location. Nenhuma divergência nos 160 eventos ou nas 4.096 combinações de nomes, valores, Unicode e escapes. Os quatro casos novos exercitam %FF denso, escape inválido final, percentuais crus e fronteiras entre escapes, separadores e controles. As expectativas adicionais foram escritas a partir do contrato. O ZIP inclui os resultados individuais, o código anterior, os testes e o manifesto.

O build público gerou 529 arquivos. O typecheck e a análise ES5 passaram. A comparação reutilizou a exportação anterior de main. O ESLint teve zero erros e quatro avisos preexistentes. O Next.js informou dois lockfiles. A documentação pública direta da AWS retornou HTTP 403 no ambiente. Foram consultados os capítulos correspondentes no repositório oficial da AWS para formato de evento, recursos JavaScript, restrições, cotas e testes. [Documentação oficial arquivada](https://github.com/awsdocs/amazon-cloudfront-developer-guide/tree/main/doc_source)

## Próxima homologação em DEVELOPMENT e rollback

Usar [TestFunction](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/test-function.html) somente em uma etapa autorizada. O ZIP contém 58 prioritários (união dos 49 casos de atenção, prioridades anteriores e quatro novos). O plano em `resultados/rodadas.json` prevê três rodadas dos 164 eventos, em ordens diferentes, totalizando 492 chamadas planejadas. A primeira prioriza os sete erros e os picos. Conservar todas as amostras, sem descartar aquecimento, picos, falhas ou novas tentativas.

Somente com autorização separada para a AWS. Preservar a configuração e as associações. Não avançar em caso de divergência inexplicada ou trabalho concorrente.

1. **Antes da primeira alteração na AWS**, obter autorização específica e capturar os bytes exatos da função em LIVE com `get-function --stage LIVE`. Guardar o arquivo fora do código candidato e registrar ETag, SHA-256, runtime e associação. Se o ETag ou hash for diferente do valor relatado, investigar o estado atual antes de prosseguir. Repetir a captura completa para DEVELOPMENT, incluindo seu código anterior em arquivo separado. Registrar a linha de base HTTP e verificar os dois ETags novamente antes de escrever.
2. Se o código já for idêntico, dispensar a escrita. Caso contrário, carregar os bytes do candidato na função existente, somente em DEVELOPMENT, com o ETag vigente dessa etapa como precondição. Conferir novamente hash, runtime e ETag do candidato armazenado.
3. Para cada rodada conferir identidade, integridade, associação e ETags. Executar TestFunction com o ETag testado como If-Match e o JSON intacto. Registrar horário, evento, rodada, ETag, status de API, resposta bruta, erro e Compute utilization. Interromper imediatamente por perda de integridade, autenticação, permissão ou concorrência. Em falha isolada de API, guardar o erro e prosseguir se a integridade estiver assegurada. Registrar erros de execução separadamente de divergências funcionais. Prosseguir após erro de runtime ou qualquer pico de utilização. Comparar com `resultados/esperados.json` pelo comparador v4. Apurar mínimo, máximo e mediana por cenário. Sem três medições válidas, deixar as estatísticas incompletas. Exigir 100% de aprovação e todas as medições até 50%. Qualquer exceção requer revisão humana. Revalidar LIVE e HTTP. Para desfazer somente a atualização em DEVELOPMENT, restaurar seu próprio backup com If-Match após excluir alterações concorrentes e conferir os bytes novamente.
4. Na etapa 02A.03, após aprovação específica, publicar somente a revisão testada usando o ETag correspondente. Verificar funções e associações, os dois domínios, GET e HEAD, query string, raiz, rotas amigáveis com e sem barra, URLs HTML e rotas inexistentes. Conferir que desconhecidas mantêm a resposta de erro aplicável. Testar um MP4 autorizado com Range e verificar HTTP 206, `Content-Range`, reprodução e cache.
5. Para rollback autorizado, verificar os ETags e hashes atuais, guardar também a revisão que será substituída e restaurar em DEVELOPMENT a cópia exata da LIVE anterior com a precondição vigente. Reexecutar os testes esperados para a versão anterior. Publicar apenas com nova autorização e o ETag validado. Depois, verificar o hash em LIVE, a associação e o comportamento HTTP, registrando o eventual retorno das limitações anteriores.

| Evento para DEVELOPMENT | Resultado esperado do handler |
| --- | --- |
| `www-parametros.json` | 301 para o domínio principal com a consulta, inclusive tags repetidas e vazias |
| `www-head.json` | 301 com o caminho e sem `?` |
| `apex-raiz.json` | `/` intacta |
| `apex-filantropia-barra.json` | `/filantropia.html`, com a mesma query string |
| `apex-sede-brasilia.json` | `/sedes/brasilia.html` |
| `apex-html.json` | URI HTML intacta |
| `apex-media-range.json` | URI e Range intactos. A chave é sintética para o teste da função |
| `apex-desconhecida.json` | Requisição intacta, sem fallback |
| `64-parametros.json` e `128-parametros.json` | 301 para o apex em `/agenda`, de p0 a p63 ou p127, cada valor igual a abc |
| `64-repetidos.json` e `128-repetidos.json` | 301 para o apex em `/agenda`, valores de tag em ordem de p0 a p63 ou p127 |
| `consulta-extensa.json` | 301 em `/agenda`, q com 7.000 letras a |
| `escapes.json` | 301 em `/agenda` com consulta `%2B%20+%25zz%26%3D=a%C3%A7%C3%A3o%20%F0%9F%8F%8D+%20%2b%26%3D%26%3D%25%250%25` |
| `caminho-extenso.json` | Requisição intacta, sem Location devido ao segmento `.%2E` |

O 301 concentra o domínio em HTTPS. As variantes amigáveis e HTML continuam acessíveis conforme a origem e a política de cache. A reescrita converge para o mesmo URI interno, e o efeito real no cache e no SEO exige observação pós-publicação. Navegadores podem reutilizar redirecionamentos 301 antigos sem consultar a versão nova. Use sessão limpa para os testes e considere esse efeito no rollback.

O custo incremental previsto de infraestrutura é **R$ 0,00** para a alteração proposta, com a função existente e o plano Free. Os quatro vídeos definitivos continuam fora desta etapa.
