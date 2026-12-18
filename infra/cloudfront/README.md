# Correção 02A.02 — Roteamento no CloudFront

## Arquitetura e candidato

A função candidata substitui, após aprovação futura, o código de `redirect-www-to-apex-mcospapas` na associação Viewer request do behavior Default (*). O site continua em exportação estática Next.js, com origem S3, Default root object e política de cache existentes. A correção não precisa de um novo behavior, serviço ou dependência de produção.

O comportamento LIVE relatado pela auditoria responde com 301 de `www` para o domínio principal usando apenas `request.uri`. Segundo o relato, descarta a consulta e encaminha URLs do domínio principal sem converter as rotas amigáveis. Não foi encontrado código-fonte LIVE integral versionado nem relatório de homologação anexado a esta tarefa. A auditoria forneceu o ETag `ETVPDKIKX0DER` e o SHA-256 `ea61ee11946401299796664a2ed2ec3d2d15b2972a5862ef3a5c8a857ada7711`. A conferência dos bytes LIVE está pendente.

O [JavaScript candidato](redirect-www-to-apex-mcospapas.js) pode ser usado diretamente pelo Work:

- Tamanho de **4.191 bytes**.
- SHA-256 `1d42924b832fde426a975a49672744998168aa30dd0e8b5f2474e34230603eb3`.
- Sintaxe ECMAScript 5 e APIs documentadas de strings, arrays, objetos e `encodeURIComponent`. O código não usa módulos, rede, filesystem, temporizadores ou logs. CloudFront Functions limita o código a 10 KB e a memória a 2 MB. A métrica **Compute utilization** de 0 a 100 deve ser lida junto com os erros e a saída da função em DEVELOPMENT. [Runtime 2.0](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-javascript-runtime-20.html) · [Restrições](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-function-restrictions.html) · [Cotas](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html)

## Segundo ajuste — caminhos extensos

O pacote externo `02A02-regressao-caminho-extenso.zip` registra a homologação de 17/12/2026 em DEVELOPMENT do [PR #42](https://github.com/pedrocordova82/ospapas-site/pull/42), merge `1d0787f`, 3.592 bytes, SHA-256 `45769ada3ea0077d9e4c1182213bf87a1fd36d5e05ab27428c1626a77f66897a`. O comparador v2 confirmou 86 de 87 aprovações, incluindo os 82 casos originais. A utilização foi de 6% a 28%, média de 7,95% e mediana de 7%. O resumo registra LIVE preservada e 11 verificações HTTP aprovadas antes e depois. Esses dados pertencem à versão anterior.

Em `caminho-extenso`, a URI GET contém uma barra, 7.000 letras a e `/.%2E/x`, totalizando 7.008 bytes. A travessia exige devolver o pedido intacto. A AWS registrou `RangeError: Instruction limit exceeded`, saída `{}` e 18% de utilização. A mensagem difere do erro anterior de regex e a execução falhou antes da comparação. A varredura de cada caractere é a hipótese principal. A resposta não identifica a instrução exata.

### Validação da URI

Apenas `isSafeRedirectPath` mudou no código de produção. Buscas nativas com `indexOf` verificam barra inicial, barras duplicadas, espaços, delimitadores crus e barras codificadas. Para caminhos com escapes, `decodeURIComponent` produz uma cópia de inspeção em uma passagem. Somente `URIError` ativa a verificação individual dos escapes na URI original. Ela rejeita hexadecimal inválido, controles e barras proibidas, mas preserva o contrato para bytes como `%FF`. Nesse caso, somente pontos codificados são substituídos na cópia. Outros erros se propagam.

A inspeção cobre barra invertida, DEL e os 32 controles ASCII. Uma barra adicional na cópia permite verificar `/./` e `/../` inclusive no fim do caminho. O 301 usa a URI original sem decodificar novamente, truncar ou modificar a consulta.

O trabalho total é linear no tamanho da URI, com espaço auxiliar linear. A quantidade de buscas por controles é fixa. Em caso de URIError, o laço adicional avança de escape em escape. Os piores casos incluem milhares de escapes seguidos por um inválido no fim, bytes fora de UTF-8, muitos pontos codificados e consultas extensas com muitas repetições.

| Cenário local | Iterações no PR #42 | Iterações no candidato |
| --- | ---: | ---: |
| caminho-extenso | 7.004 | 32 |
| 4.000 segmentos curtos | 7.999 | 32 |
| 2.700 escapes %41 | 2.700 | 32 |
| 2.700 escapes %FF | 2.700 | 2.732 |
| 2.700 escapes %41 e %zz no fim | 2.701 | 2.701 |

A instrumentação local conta entradas nos laços explícitos da função de validação em cópias temporárias. A contagem exclui operações internas das funções nativas e chamadas auxiliares. Caminhos curtos podem exigir mais buscas. Node não mede o orçamento de instruções nem o Compute utilization do CloudFront. Testar especialmente o custo da decodificação, os casos de URIError e o comportamento de escapes inválidos no runtime real.

A cota documentada de URL é 8.192 **bytes**. Os novos testes usam `Buffer.byteLength` em UTF-8 da URL com esquema, host, caminho e consulta. A maior URL tem 8.191 bytes. O comprimento JavaScript conta unidades UTF-16. Por exemplo, 🏍 ocupa duas unidades e quatro bytes UTF-8. A forma percentual ocupa 12 bytes ASCII. O tamanho do evento JSON é conferido separadamente. Nenhum limite de comprimento foi adicionado ao handler.

## Histórico de regressões no runtime cloudfront-js-2.0

O pacote de evidências `02A02-regressoes-codex.zip` contém os dois eventos, respostas e resultados esperados do candidato do [PR #41](https://github.com/pedrocordova82/ospapas-site/pull/41) (2.278 bytes, SHA-256 `32d28bdbf5fd28235eb531dbcfc3db05447e0bc268685f66dc999eb21cde1e45`). Segundo o relato da homologação externa em DEVELOPMENT, o comparador marcou 80 de 82 casos como aprovados. A utilização variou de 6% a 28%, com média de 7,52% e mediana de 7%. LIVE foi preservada e os 11 testes HTTP passaram antes e depois. Essas medições pertencem exclusivamente à versão anterior.

- **www-parametros** houve um falso negativo com 14% de utilização. A AWS retornou 301 para `https://mcospapas.com.br/filantropia?tag=papas&tag=&tag=bras%C3%ADlia&utm_medium=social&busca=a+b%2Bc%26d%3De&origem=instagram`. O esperado colocava `origem` no início. O comparador local agora compara o destino exato e um mapa de nomes crus para listas ordenadas de valores crus, sem decodificar nem ordenar a saída da função. Os testes negativos cobrem perda, duplicação, troca de valores, escapes e destino. O comparador externo v2 foi ajustado na segunda homologação.
- **64-parametros** houve erro real com 28% de utilização, `FunctionOutput` igual a `{}` e `RangeError: Regex execute instruction limit exceeded`. O evento tem 64 nomes distintos e 64 valores. A versão antiga executava um replace global por nome e valor, totalizando 128 chamadas além das regex do caminho. O erro não traz a posição da falha. A repetição é a hipótese principal, e o percentual de computação isolado não permite descartar esse limite.

O PR #42 eliminou as regex e preservou a ordem dos valores repetidos. Após `encodeURIComponent`, uma varredura com `indexOf` avança entre escapes, restaura `%2B` gerado para o sinal literal e desfaz `%25` apenas antes de dois hexadecimais. A serialização permanece idêntica neste ajuste.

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
  CLOUDFRONT_EXPORT_MAIN=/caminho/main/web/out \
  CLOUDFRONT_EXPORT_DEV=/caminho/desenvolvimento/web/out \
  node --test infra/cloudfront/*.test.cjs
```

O primeiro comando executa os testes locais e registra a verificação das exportações como ignorada. Para a execução completa, extraia o ZIP de regressão recebido, valide seu SHA256SUMS e indique a raiz em `CLOUDFRONT_PR42`. Sem essa variável, a matriz externa e o diferencial não são registrados. O segundo comando também requer os dois diretórios de exportação.

| Validação local | Resultado |
| --- | --- |
| Suíte anterior, inclusive exportações | 155 aprovados |
| Novos eventos em `casos-caminhos.cjs` | 46 aprovados |
| Todos os bytes escapados e propagação de RangeError | 2 testes aprovados |
| Matriz v2 com resultados esperados originais | 87 aprovados |
| Diferencial com PR #42 | 1 teste aprovado, 46 casos novos e 4.096 combinações determinísticas |
| Total Node | 291 aprovados, zero falhas e zero ignorados |

Os testes conferem o objeto completo, inclusive método, query string, cookies, Range e identidade da requisição encaminhada. Os novos resultados esperados foram definidos pelo contrato. A matriz inclui caminhos de 1.000, 2.000, 4.000, 7.000 e 8.163 bytes, travessia no início, meio e fim, separadores, controles, Unicode, escapes densos, consulta de 4.000 letras e 128 parâmetros combinados com 128 valores repetidos.

O build público gerou 529 arquivos. O typecheck e a análise ES5 passaram. A comparação reutilizou a exportação anterior de main. O ESLint teve zero erros e quatro avisos preexistentes. O Next.js informou dois lockfiles. A documentação pública direta da AWS retornou HTTP 403 no ambiente. Foram consultados os capítulos correspondentes no repositório oficial da AWS para formato de evento, recursos JavaScript, restrições, cotas e testes. [Documentação oficial arquivada](https://github.com/awsdocs/amazon-cloudfront-developer-guide/tree/main/doc_source)

## Nova homologação em DEVELOPMENT e rollback

Somente com autorização separada para a AWS. Preservar a configuração e as associações. Não avançar em caso de divergência inexplicada ou trabalho concorrente.

1. **Antes da primeira alteração na AWS**, obter autorização específica e capturar os bytes exatos da função em LIVE com `get-function --stage LIVE`. Guardar o arquivo fora do código candidato e registrar ETag, SHA-256, runtime e associação. Se o ETag ou hash for diferente do valor relatado, investigar o estado atual antes de prosseguir. Repetir a captura completa para DEVELOPMENT, incluindo seu código anterior em arquivo separado. Registrar a linha de base HTTP e verificar os dois ETags novamente antes de escrever.
2. Se o código já for idêntico, dispensar a escrita. Caso contrário, carregar os bytes do candidato na função existente, somente em DEVELOPMENT, com o ETag vigente dessa etapa como precondição. Conferir novamente hash, runtime e ETag do candidato armazenado.
3. Usar os [eventos JSON](events/) no console ou em `TestFunction` com `--stage DEVELOPMENT`, o ETag atual dessa etapa e `--event-object fileb://<arquivo.json>`. Executar a matriz completa do ZIP consolidado com os 87 eventos originais (incluindo os 15 versionados) e os 46 novos. Comparar com resultados/esperados.json usando o comparador v2. Começar pelo caminho-extenso e pelos casos densos. Conferir que a AWS trata os escapes conforme o contrato e que o retorno de travessia preserva a requisição inteira. Conferir erros, saída efetiva e Compute utilization de cada evento. Rejeitar erros mesmo abaixo de 50%, avaliar acima de 50% e exigir revisão a partir de 80%. Revalidar LIVE e repetir a linha de base HTTP. Para desfazer somente a atualização em DEVELOPMENT, restaurar seu próprio backup com If-Match após excluir alterações concorrentes e conferir os bytes novamente.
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
