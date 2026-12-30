# Correção 02A.02 — Roteamento no CloudFront

## Arquitetura e candidato

A função candidata substitui, após aprovação futura, o código de `redirect-www-to-apex-mcospapas` na associação Viewer request do behavior Default (*). O site continua em exportação estática Next.js, com origem S3, Default root object e política de cache existentes. A correção não precisa de um novo behavior, serviço ou dependência de produção.

O pacote da quinta homologação documenta a preservação de LIVE. Os bytes de LIVE não integram esse pacote. A etapa seguinte exige nova captura e verificação independente das duas versões antes de qualquer escrita autorizada.

O [JavaScript candidato](redirect-www-to-apex-mcospapas.js) pode ser usado diretamente pelo Work:

- Tamanho de **5.595 bytes**.
- SHA-256 `85c1176832a50768915663bcf7d2e31174854245925fe5e94584fbe80a43f18a`.
- Sintaxe ECMAScript 5 e APIs documentadas de strings, arrays, objetos e `encodeURIComponent`. O código não usa módulos, rede, filesystem, temporizadores ou logs. CloudFront Functions limita o código a 10 KB e a memória a 2 MB. A métrica **Compute utilization** de 0 a 100 deve ser lida junto com os erros e a saída da função em DEVELOPMENT. [Runtime 2.0](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-javascript-runtime-20.html) · [Restrições](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-function-restrictions.html) · [Cotas](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html)

## Ajuste do PR #45 após a quinta homologação

O pacote externo de 23/12/2026 contém a versão anterior do [PR #45](https://github.com/pedrocordova82/ospapas-site/pull/45), commit `b496583`, 3.893 bytes e SHA-256 `8220b9c96ab00dca81a03b4bc4a46a4c01c4383447b9d14fdbf91f45be990414`. Os 670 arquivos do manifesto foram conferidos. A auditoria local releu as 492 respostas fornecidas e aplicou o comparador às saídas. Em três rodadas de 164 eventos houve 483 aprovações, nove erros de execução, nenhuma divergência funcional sem erro, nenhum erro de API e nenhuma pendência. Os mesmos 161 eventos passaram três vezes. O pacote relata preservação de LIVE e 11 verificações HTTP antes e depois. Esta revisão foi feita inteiramente fora da AWS.

As nove respostas abaixo registram `RangeError: Instruction limit exceeded` e saída `{}`. A instrumentação em Node confirma a passagem pelo tratamento de SyntaxError nas duas consultas malformadas e pelo laço de nomes na outra. A AWS não forneceu uma posição de instrução. A contribuição exata de cada operação continua em aberto.

| Evento | Compute anterior R1 / R2 / R3 (%) | Iterações JS antes → agora | Chamadas de encodeURIComponent antes → agora |
| --- | --- | ---: | ---: |
| utf8-muitos-nomes | 82 / 70 / 62 | 400 → 0 | 800 → 1 |
| utf8-consulta-escape-final | 80 / 49 / 51 | 2.692 → 26 | 2 → 2 |
| utf8-consulta-percentuais | 82 / 8 / 54 | 2.701 → 1 | 2 → 2 |

### Processamento das consultas

- **Nomes distintos.** Para vários campos simples, o formato compacto de JSON.stringify permite reunir nomes e valores antes de codificar. Só se aceita o formato esperado, sem barras invertidas no JSON, sem aspas residuais e com a contagem correta. Os controles NUL e SOH nunca aparecem crus nessa representação. Servem de separadores temporários, convertidos em `=` e `&` depois da codificação. Entradas literais `%00` e `%01` ainda estão protegidas como `%2500` e `%2501` nesse ponto. Nomes e valores com aspas, controles ou barras invertidas usam o caminho por campo.
- **Valores repetidos.** A lista multiValue já inclui a primeira ocorrência. Quando tem a forma simples, uma única codificação da lista mantém a ordem e os vazios. O prefixo codificado do grupo é inserido entre os valores. Outras formas conservam o laço original. Não há regex nova.
- **Percentuais.** Primeiro restaura-se o sinal `+` gerado como `%2B`, com o escape original ainda protegido. Quando todos os dados após o prefixo são percentuais crus, o comprimento confirma que a saída já está correta. No caso de 2.700 sinais, isso evita a exceção e todas as inspeções individuais. Nos demais casos, JSON.parse valida os pares hexadecimais como escapes JSON `\u00HH` em uma cópia já codificada. Apenas a sintaxe importa, inclusive para `%FF`. Os separadores impedem a validação através de campos. Nenhum byte decodificado entra no destino.
- **Falha de validação.** Só SyntaxError ativa a recuperação. Acima de 128 fragmentos, a função testa blocos independentes com uma única subdivisão. Um bloco composto de percentuais crus é reconstruído em lote. Só os blocos mistos inválidos exigem inspeção individual. O tamanho do bloco regula o trabalho por lote e não limita a entrada. Com 2.690 escapes válidos e `%Z` ao fim, são uma iteração de nome, 22 de blocos e três de inspeção. A contrapartida é passar de uma para 23 chamadas de JSON.parse, duas com SyntaxError.

O arquivo `medir.cjs` do ZIP compara cada versão com e sem contadores em memória, exige as mesmas entradas, expectativas, saídas e identidade da requisição encaminhada. `resultados/iteracoes.csv` separa laços, codificação, parse, stringify e exceções nos 164 eventos. As contagens excluem o trabalho interno das operações nativas, alocações e coleta de lixo. Compute utilization mede a parcela do orçamento de tempo consumida. O limite de instruções pode ser atingido mesmo com uma medição de 8%. As contagens locais não estimam tempo, memória ou Compute na AWS.

### Análise dos 59 cenários acima da meta

Na quinta homologação a média foi 27,922764%, a mediana 24% e o máximo 95%. Houve 97 medições acima de 50%, 59 eventos com pelo menos uma, 28 com mediana acima de 50% e dez acima nas três rodadas. A meta continua sendo **todas as medições até 50%**.

| Prioridade nas três rodadas | Mediana anterior | Análise local |
| --- | ---: | --- |
| utf8-consulta-caminho | 74% | Uma iteração de nome. Há decodificação estrita do caminho e validação nativa da consulta extensa. |
| utf8-muitos-nomes | 70% | Uma serialização e uma codificação em lote. O custo nativo precisa de medição. |
| utf8-muitos-valores | 67% | 501 → 1 iteração e 501 → 2 codificações. |
| travessia-fim-4000 | 64% | A verificação de segmentos alcança o fim da URI. |
| longo-contrabarra | 65% | Busca de controle ou barra invertida em 7.005 bytes. |
| utf8-limite | 66% | Decodificação de URI com 8.163 bytes. |
| unicode-codificado | 64% | Decodificação de URI com 7.801 bytes. |
| grupos-com-caminho | 54% | 257 → 129 iterações e 385 → 258 codificações, com custo adicional de duas serializações. |
| bytes-com-escape-invalido | 71% | Rejeição por URIError em caminho extenso. |
| escapes-densos | 69% | Inspeção de 2.700 escapes no caminho. |

Não se removeu nenhuma proteção de caminho. As buscas nativas e a classe simples sem repetição já evitam um laço JavaScript por caractere. Nos outros 49 casos, cinco estão fora de www, 27 seguem sem redirecionamento, cinco têm consulta vazia, cinco tiveram menos iterações e sete consultas mantiveram a contagem. O ZIP cruza a matriz fornecida com o comportamento de cada evento em `resultados/analise-59.csv`. A oscilação entre rodadas com os mesmos bytes não permite separar custo do algoritmo, variações do ambiente e inicialização.

### Limites e decisão de arquitetura

A memória auxiliar e o trabalho esperado são lineares no tamanho da entrada e da saída expandida. Split, join, a representação JSON e os componentes codificados podem coexistir. Um grupo complexo pode custar uma tentativa de serialização seguida do laço convencional. Erros dispersos por todos os blocos ainda podem exigir inspeção individual de todos os escapes. É necessário confirmar a margem de memória, o comportamento do motor nativo e os limites de instruções e de tempo na AWS. A cota de URL em bytes, a representação estruturada do evento e o comprimento UTF-16 são medidas distintas. Eventos sintéticos podem ser rejeitados ou normalizados pelo serviço antes do handler.

Se o contrato exceder o orçamento real, a decisão cabe à revisão humana. Separar o redirecionamento de www em um serviço com acesso à consulta bruta e manter a reescrita estática no domínio principal evitaria reconstruir parâmetros, mas exigiria rever custo, TLS, cache, equivalência de escapes e segurança. Não houve migração, mudança de contrato, truncamento ou exclusão de eventos.

## Histórico da política UTF-8

O PR #43 esgotou instruções ao tratar 2.700 escapes %FF no caminho. O PR #44 retirou a varredura alternativa em caso de URIError. Somente bytes-fora-utf8 e escapes-literais mudaram de 301 para requisição intacta naquela revisão. O pacote mantém as 133 expectativas históricas v3 e as 160 da v4 nos diretórios de referência. A otimização atual preserva integralmente as 164 expectativas da v5, inclusive a distinção entre caminho e consulta. O comportamento de redirecionamento não autoriza nem bloqueia acesso ao S3.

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
  CLOUDFRONT_PR45=/caminho/pacote-v5-extraido \
  CLOUDFRONT_EXPORT_MAIN=/caminho/main/web/out \
  CLOUDFRONT_EXPORT_DEV=/caminho/desenvolvimento/web/out \
  node --test infra/cloudfront/*.test.cjs
```

O primeiro comando roda as suítes locais e ignora o teste de exportações. O segundo inclui os dois diretórios de exportação e pacotes extraídos. Valide os manifestos antes de executar. Sem as variáveis de cada pacote, os testes externos correspondentes não são registrados.

| Validação local | Resultado |
| --- | --- |
| Suíte original com exportações | 155 aprovados |
| Eventos definidos em casos-caminhos.cjs | 77 aprovados |
| Bytes isolados, exceções e retorno antes da consulta | 3 aprovados |
| Matriz v2 inalterada | 87 aprovados |
| Matriz v3 revisada e comparação histórica com PR #43 | 133 aprovados |
| Diferenciais contra PR #42 e PR #43 | 2 aprovados |
| Matriz v4 original e diferencial com PR #44 | 160 eventos e 1 teste com 4.096 combinações aprovados |
| Matriz v5 original e diferencial com PR #45 | 164 eventos e 4.096 combinações em duas formas, plana e com repetições |
| Fronteiras de blocos, separadores e controles | 1 aprovado |
| Total Node, incluindo cobertura sobreposta | 784 aprovados, zero falhas e zero ignorados |

A comparação com a versão anterior do PR #45 exige igualdade estrita inclusive em Location. Nenhuma divergência nos 164 eventos e nas 8.192 comparações geradas. O teste adicional cobre fronteiras de 127, 128, 129 e 257 fragmentos. Não houve adição de eventos à matriz. O build público exportou 529 arquivos. TypeScript, sintaxe ES5 e git diff --check passaram. A validação das rotas reutilizou a exportação anterior de main. O ESLint registrou quatro avisos preexistentes e zero erros. O Next.js indicou dois lockfiles.

## Sexta homologação em DEVELOPMENT e rollback

O ZIP inclui o plano em `resultados/plano.json`, o comparador, o consolidador local e as instruções de retomada. Nenhuma chamada AWS foi feita nesta revisão. Somente com autorização específica e sem publicação em LIVE, usar [TestFunction](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/test-function.html) em duas fases.

- **Experimental.** Três rodadas com os três eventos reprovados, alternando a ordem. Verificar os nove resultados completos, erros, métricas e integridade antes de iniciar a fase completa. Em caso de falha ou extrapolação da meta, parar ao fim da fase para revisão humana.
- **Completa.** Três rodadas de 164 eventos em ordens diferentes, com 492 novas medições. As nove experimentais ficam separadas. Gravar cada resposta integral em arquivo independente e imutável por fase, rodada e evento. Retomar só os pendentes, depois de reconferir hashes e ETags. Conservar todas as falhas, picos e novas tentativas.

Somente com autorização separada para a AWS. Preservar a configuração e as associações. Não avançar em caso de divergência inexplicada ou trabalho concorrente.

1. **Antes da primeira alteração na AWS**, obter autorização específica e capturar os bytes exatos da função em LIVE com `get-function --stage LIVE`. Guardar o arquivo fora do código candidato e registrar ETag, SHA-256, runtime e associação. Se o ETag ou hash for diferente do valor relatado, investigar o estado atual antes de prosseguir. Repetir a captura completa para DEVELOPMENT, incluindo seu código anterior em arquivo separado. Registrar a linha de base HTTP e verificar os dois ETags novamente antes de escrever.
2. Se o código já for idêntico, dispensar a escrita. Caso contrário, carregar os bytes do candidato na função existente, somente em DEVELOPMENT, com o ETag vigente dessa etapa como precondição. Conferir novamente hash, runtime e ETag do candidato armazenado.
3. Para cada rodada conferir identidade, integridade, associação e ETags. Executar TestFunction com o ETag testado como If-Match e o JSON intacto. Registrar horário, evento, rodada, ETag, status de API, resposta bruta, erro e Compute utilization. Interromper imediatamente por perda de integridade, autenticação, permissão ou concorrência. Em falha isolada de API, guardar o erro e prosseguir se a integridade estiver assegurada. Registrar erros de execução separadamente de divergências funcionais. Prosseguir após erro de runtime ou qualquer pico de utilização. Comparar com `resultados/esperados.json` pelo comparador fornecido na v5. Apurar mínimo, máximo e mediana por cenário. Sem três medições válidas, deixar as estatísticas incompletas. Exigir 100% de aprovação e todas as medições até 50%. Qualquer exceção requer revisão humana. Revalidar LIVE e HTTP. Para desfazer somente a atualização em DEVELOPMENT, restaurar seu próprio backup com If-Match após excluir alterações concorrentes e conferir os bytes novamente.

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
