# Correção 02A.02 — Roteamento no CloudFront

## Arquitetura e candidato

A função candidata substitui, após aprovação futura, o código de `redirect-www-to-apex-mcospapas` na associação Viewer request do behavior Default (*). O site continua em exportação estática Next.js, com origem S3, Default root object e política de cache existentes. A correção não precisa de um novo behavior, serviço ou dependência de produção.

O comportamento LIVE relatado pela auditoria responde com 301 de `www` para o domínio principal usando apenas `request.uri`. Segundo o relato, descarta a consulta e encaminha URLs do domínio principal sem converter as rotas amigáveis. Não foi encontrado código-fonte LIVE integral versionado nem relatório de homologação anexado a esta tarefa. A auditoria forneceu o ETag `ETVPDKIKX0DER` e o SHA-256 `ea61ee11946401299796664a2ed2ec3d2d15b2972a5862ef3a5c8a857ada7711`. A conferência dos bytes LIVE está pendente.

O [JavaScript candidato](redirect-www-to-apex-mcospapas.js) pode ser usado diretamente pelo Work:

- Tamanho de **3.932 bytes**.
- SHA-256 `bf204e4304eff46a35547569ef7735626a317334f93a188914d65bdfea57f79c`.
- Sintaxe ECMAScript 5 e APIs documentadas de strings, arrays, objetos e `encodeURIComponent`. O código não usa módulos, rede, filesystem, temporizadores ou logs. CloudFront Functions limita o código a 10 KB e a memória a 2 MB. A métrica **Compute utilization** de 0 a 100 deve ser lida junto com os erros e a saída da função em DEVELOPMENT. [Runtime 2.0](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-javascript-runtime-20.html) · [Restrições](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-function-restrictions.html) · [Cotas](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html)

## Revisão arquitetural — política UTF-8 no redirecionamento

O pacote `02A02-regressao-utf8-pr43.zip` registra a homologação externa de 18/12/2026 em DEVELOPMENT do [PR #43](https://github.com/pedrocordova82/ospapas-site/pull/43), merge `70da02c`. Candidato anterior de 4.191 bytes, SHA-256 `1d42924b832fde426a975a49672744998168aa30dd0e8b5f2474e34230603eb3`.

Dos 133 eventos previstos, 20 eram prioritários. O primeiro, `bytes-fora-utf8`, recebeu `RangeError: Instruction limit exceeded`, saída `{}` e 79% de utilização. A execução parou com 132 pendentes. O resumo registra 11 verificações HTTP aprovadas antes e depois e LIVE preservada. O pacote não inclui backups nem cabeçalhos HTTP. Nenhuma dessas medições comprova o comportamento do novo candidato.

O PR #43, ao receber URIError, examinava cada escape para aceitar bytes fora de UTF-8. Essa é a principal hipótese para a falha. O erro não aponta a instrução exata. Para o site institucional, o contrato revisado exige um caminho decodificável para construir Location. A política não autoriza nem bloqueia acesso ao S3.

### Expectativas históricas e revisadas

| Evento v3 | Histórico em Node | Contrato revisado |
| --- | --- | --- |
| `bytes-fora-utf8` | 301 com 2.700 escapes %FF em 8.101 bytes de URI | Encaminhar requisição intacta |
| `escapes-literais` | 301 com %FF entre outros escapes | Encaminhar requisição intacta |
| Outros 131 | Expectativa fornecida no pacote v3 | Idêntica |

No ZIP de auditoria, `anterior/resultados/esperados.json` guarda as 133 expectativas originais. `resultados/esperados.json` combina as 133 revisadas e os 27 casos adicionais. Para os dois eventos autorizados, a expectativa é uma cópia da requisição de entrada. Os novos casos usam resultados declarados pelo contrato em `casos-caminhos.cjs`. Nenhuma expectativa foi extraída da execução do novo candidato.

### Implementação e complexidade

A única alteração no código de produção fica no tratamento de erro de `isSafeRedirectPath`. As buscas nativas verificam a barra inicial, barras duplicadas, espaços, delimitadores e barras codificadas. Quando há escapes, `decodeURIComponent` cria uma cópia apenas para inspeção. Se lançar `URIError`, a função de validação retorna falso imediatamente e o handler devolve o mesmo objeto de requisição, sem processar a consulta, construir Location, reescrever a URI ou criar outra resposta. As demais exceções se propagam.

Continuam valendo as verificações de barra invertida, DEL, controles ASCII e segmentos de travessia literais, codificados ou mistos. Para entradas válidas, o 301 usa host fixo e URI original. A política não se estende à consulta. Por exemplo, `%FF` no parâmetro q continua preservado. A serialização e as demais partes do candidato permanecem idênticas byte a byte ao PR #43.

No pior caso, tempo e espaço auxiliar continuam lineares no tamanho da URI e da consulta serializada. A validação deixa de fazer trabalho JavaScript por escape após URIError. A decodificação nativa ainda pode percorrer quase toda a URI quando o erro está no final. O caminho válido mantém até 32 buscas de controles. Não há truncamento, limite artificial, regex ou nova dependência no candidato.

### Medição local e riscos residuais

| Evento | Laços de caminho no PR #43 | Laços de caminho no candidato | Laço de encodeQueryPart no candidato |
| --- | ---: | ---: | ---: |
| bytes-fora-utf8 | 2.732 | 0 | 0 |
| escapes-literais | 37 | 0 | 0 |
| utf8-invalido-com-consulta | 33 | 0 | 0 |
| utf8-consulta-mais | 32 | 32 | 8.100 |
| utf8-consulta-escapes | 32 | 32 | 2.700 |
| utf8-consulta-reservados | 32 | 32 | 2.700 |
| utf8-consulta-multibyte | 32 | 32 | 2.700 |

`auditar.cjs` no ZIP instrumenta cópias temporárias em Node e compara suas saídas com as versões originais. As contagens são entradas em laços explícitos. Elas excluem trabalho nativo e não correspondem a instruções internas nem a Compute utilization. Uma contagem zero ainda inclui o custo da tentativa de decodificação.

O principal risco observado é a consulta com 8.100 sinais +. A codificação intermediária produz 24.300 caracteres antes da restauração dos sinais. A URL pública de teste tem 8.138 bytes. Os fragmentos temporários também consomem memória. Escapes preservados exigem verificações hexadecimais. Muitos nomes ou valores multiplicam as chamadas ao codificador, mesmo com poucos escapes. A serialização homologada foi mantida para medir esse risco separadamente em DEVELOPMENT.

### Limites e compatibilidade

- **Tempo** — Compute utilization representa a fração percentual do tempo permitido para execução. Apenas TestFunction e as métricas da AWS medem essa utilização.
- **Instruções** — o runtime pode interromper a execução abaixo de 100% de utilização. Não inferir uma cota de instruções pela duração de um teste Node. Verificar também erros de regex e saída vazia.
- **Memória** — a função dispõe de 2 MB e o código tem cota própria de 10 KB. Tamanho da saída, cópias e fragmentos intermediários influenciam a memória de execução.
- **URL** — o máximo documentado é 8.192 bytes. As novas URLs de teste chegam a 8.191 bytes incluindo esquema, host, caminho e consulta. `Buffer.byteLength` mede bytes UTF-8 em Node. Uma letra á ocupa uma unidade de string JavaScript, dois bytes UTF-8 ou seis caracteres em %C3%A1. O tamanho do evento JSON é verificado separadamente.

## Histórico do segundo ajuste

O pacote de 17/12/2026 do [PR #42](https://github.com/pedrocordova82/ospapas-site/pull/42) registrou 86/87 aprovações. Em `caminho-extenso`, uma travessia ao fim de 7.008 bytes causou limite de instruções com 18% de utilização. O PR #43 substituiu a varredura por caractere por buscas nativas. A terceira homologação interrompeu antes de repetir esse cenário. Ele continua prioritário.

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
  CLOUDFRONT_PR43=/caminho/pacote-v3-extraido \
  CLOUDFRONT_EXPORT_MAIN=/caminho/main/web/out \
  CLOUDFRONT_EXPORT_DEV=/caminho/desenvolvimento/web/out \
  node --test infra/cloudfront/*.test.cjs
```

O primeiro comando roda as suítes locais e ignora o teste de exportações. O segundo inclui os dois diretórios de exportação e pacotes extraídos. Valide os manifestos antes de executar. Sem as variáveis de cada pacote, os testes externos correspondentes não são registrados.

| Validação local | Resultado |
| --- | --- |
| Suíte original com exportações | 155 aprovados |
| Eventos definidos em casos-caminhos.cjs | 46 anteriores e 27 novos aprovados |
| Bytes isolados, exceções e retorno antes da consulta | 3 aprovados |
| Matriz v2 inalterada | 87 aprovados |
| Matriz v3 revisada e comparação histórica com PR #43 | 133 aprovados |
| Diferenciais contra PR #42 e PR #43 | 2 aprovados |
| Total Node, incluindo cobertura sobreposta | 453 aprovados, zero falhas e zero ignorados |

O diferencial do PR #43 confirmou 131 respostas históricas preservadas e duas mudanças autorizadas. Entre os 27 novos eventos, nove são incompatíveis com UTF-8 e antes geravam 301. Das 4.096 combinações determinísticas, 196 também mudaram somente por esse motivo. A validação independente usa `isUtf8` sobre os bytes consecutivos escapados nos testes Node. O teste de bytes isolados considera inválidos os bytes a partir de 128 sem continuação válida. As verificações exigem igualdade dos campos e identidade do objeto encaminhado, inclusive Range, cookies, método e consulta.

O build público gerou 529 arquivos. O typecheck e a análise ES5 passaram. A comparação reutilizou a exportação anterior de main. O ESLint teve zero erros e quatro avisos preexistentes. O Next.js informou dois lockfiles. A documentação pública direta da AWS retornou HTTP 403 no ambiente. Foram consultados os capítulos correspondentes no repositório oficial da AWS para formato de evento, recursos JavaScript, restrições, cotas e testes. [Documentação oficial arquivada](https://github.com/awsdocs/amazon-cloudfront-developer-guide/tree/main/doc_source)

## Quarta homologação em DEVELOPMENT e rollback

O arquivo `resultados/prioritarios.json` do ZIP ordena 33 eventos, mantendo os 20 prioritários anteriores. Comece pelos dois eventos alterados, retorno antes da consulta, falhas no fim, Unicode válido no limite e caminho-extenso. Em seguida, priorize as consultas densas, 400 nomes e 500 valores repetidos. Confirme o comportamento de URIError e a preservação da requisição inteira, inclusive para retornos sem Location. O restante da matriz segue obrigatório.

Somente com autorização separada para a AWS. Preservar a configuração e as associações. Não avançar em caso de divergência inexplicada ou trabalho concorrente.

1. **Antes da primeira alteração na AWS**, obter autorização específica e capturar os bytes exatos da função em LIVE com `get-function --stage LIVE`. Guardar o arquivo fora do código candidato e registrar ETag, SHA-256, runtime e associação. Se o ETag ou hash for diferente do valor relatado, investigar o estado atual antes de prosseguir. Repetir a captura completa para DEVELOPMENT, incluindo seu código anterior em arquivo separado. Registrar a linha de base HTTP e verificar os dois ETags novamente antes de escrever.
2. Se o código já for idêntico, dispensar a escrita. Caso contrário, carregar os bytes do candidato na função existente, somente em DEVELOPMENT, com o ETag vigente dessa etapa como precondição. Conferir novamente hash, runtime e ETag do candidato armazenado.
3. Usar os [eventos JSON](events/) no console ou em `TestFunction` com `--stage DEVELOPMENT`, o ETag atual dessa etapa e `--event-object fileb://<arquivo.json>`. Executar a matriz completa do ZIP consolidado com os 133 eventos originais e os 27 novos. Comparar com resultados/esperados.json usando o comparador v2. Começar pelo caminho-extenso e pelos casos densos. Conferir que a AWS trata os escapes conforme o contrato e que o retorno de travessia preserva a requisição inteira. Conferir erros, saída efetiva e Compute utilization de cada evento. Rejeitar erros mesmo abaixo de 50%, avaliar acima de 50% e exigir revisão a partir de 80%. Revalidar LIVE e repetir a linha de base HTTP. Para desfazer somente a atualização em DEVELOPMENT, restaurar seu próprio backup com If-Match após excluir alterações concorrentes e conferir os bytes novamente.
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
