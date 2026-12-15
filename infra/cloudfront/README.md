# Correção 02A.02 — Roteamento no CloudFront

## Arquitetura e candidato

A função candidata substitui, após aprovação futura, o código de `redirect-www-to-apex-mcospapas` na associação Viewer request do behavior Default (*). O site continua em exportação estática Next.js, com origem S3, Default root object e política de cache existentes. A correção não precisa de um novo behavior, serviço ou dependência de produção.

O comportamento LIVE relatado pela auditoria responde com 301 de `www` para o domínio principal usando apenas `request.uri`. Segundo o relato, descarta a consulta e encaminha URLs do domínio principal sem converter as rotas amigáveis. Não foi encontrado código-fonte LIVE integral versionado nem relatório de homologação anexado a esta tarefa. A auditoria forneceu o ETag `ETVPDKIKX0DER` e o SHA-256 `ea61ee11946401299796664a2ed2ec3d2d15b2972a5862ef3a5c8a857ada7711`. A conferência dos bytes LIVE está pendente.

O [JavaScript candidato](redirect-www-to-apex-mcospapas.js) pode ser usado diretamente pelo Work:

- Tamanho de **3.592 bytes**.
- SHA-256 `45769ada3ea0077d9e4c1182213bf87a1fd36d5e05ab27428c1626a77f66897a`.
- Sintaxe ECMAScript 5 e APIs documentadas de strings, arrays, objetos e `encodeURIComponent`. O código não usa módulos, rede, filesystem, temporizadores ou logs. CloudFront Functions limita o código a 10 KB e a memória a 2 MB. O limite de execução é expresso pela métrica **Compute utilization** de 0 a 100, a conferir em DEVELOPMENT. [Runtime 2.0](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-javascript-runtime-20.html) · [Restrições](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/edge-function-restrictions-all.html) · [Cotas](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html)

## Regressões no runtime cloudfront-js-2.0

O pacote de evidências `02A02-regressoes-codex.zip` contém os dois eventos, respostas e resultados esperados do candidato do [PR #41](https://github.com/pedrocordova82/ospapas-site/pull/41) (2.278 bytes, SHA-256 `32d28bdbf5fd28235eb531dbcfc3db05447e0bc268685f66dc999eb21cde1e45`). Segundo o relato da homologação externa em DEVELOPMENT, o comparador marcou 80 de 82 casos como aprovados. A utilização variou de 6% a 28%, com média de 7,52% e mediana de 7%. LIVE foi preservada e os 11 testes HTTP passaram antes e depois. Essas medições pertencem exclusivamente à versão anterior.

- **www-parametros** houve um falso negativo com 14% de utilização. A AWS retornou 301 para `https://mcospapas.com.br/filantropia?tag=papas&tag=&tag=bras%C3%ADlia&utm_medium=social&busca=a+b%2Bc%26d%3De&origem=instagram`. O esperado colocava `origem` no início. O comparador local agora compara o destino exato e um mapa de nomes crus para listas ordenadas de valores crus, sem decodificar nem ordenar a saída da função. Os testes negativos cobrem perda, duplicação, troca de valores, escapes e destino. O comparador externo requer ajuste separado.
- **64-parametros** houve erro real com 28% de utilização, `FunctionOutput` igual a `{}` e `RangeError: Regex execute instruction limit exceeded`. O evento tem 64 nomes distintos e 64 valores. A versão antiga executava um replace global por nome e valor, totalizando 128 chamadas além das regex do caminho. O erro não traz a posição da falha. A repetição é a hipótese principal, e o percentual de computação isolado não permite descartar esse limite.

O candidato elimina todas as regex da função. Após `encodeURIComponent`, uma varredura com `indexOf` avança entre escapes, restaura `%2B` gerado para o sinal literal e desfaz `%25` apenas antes de dois hexadecimais. A validação do caminho verifica os bytes escapados sem mudar a URI e mantém uma contagem de pontos por segmento para reconhecer travessia inclusive mista. Um erro de limite do runtime deve aparecer nos testes. O tratamento de eventos inválidos fica restrito a URIError e TypeError.

O custo é linear no tamanho do caminho, da entrada e da saída serializada, incluindo nomes repetidos. A validação do caminho usa espaço auxiliar constante e a consulta usa espaço linear para reunir os fragmentos. Não há truncamento ou teto artificial. Node não reproduz o orçamento interno de instruções ou a medição de Compute utilization da AWS. É obrigatório testar novamente em DEVELOPMENT antes de considerar publicação.

## Redirecionamento e reescrita

Somente o Host `www.mcospapas.com.br` recebe o 301, com destino formado pelo domínio fixo `https://mcospapas.com.br`, pelo caminho e pela consulta. A comparação aceita variações de caixa do nome DNS. Host repetido ou com porta, sufixo, ponto final ou caracteres extras segue sem intervenção. Caminhos ambíguos, como barras duplicadas, barras invertidas, segmentos de travessia, controles e sequências percentuais inválidas, também seguem sem redirecionamento. A análise usa o caminho que o CloudFront entrega ao handler, sem decodificação ou normalização adicional.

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
node --test infra/cloudfront/redirect-www-to-apex-mcospapas.test.cjs
CLOUDFRONT_EXPORT_MAIN=/caminho/main/web/out \
  CLOUDFRONT_EXPORT_DEV=/caminho/desenvolvimento/web/out \
  node --test infra/cloudfront/redirect-www-to-apex-mcospapas.test.cjs
```

O primeiro comando roda os testes da função em Node, sem precisar de build. O segundo inclui a conferência da lista contra os arquivos HTML de ambas as exportações e testa que as requisições a todos os arquivos existentes passam intactas.

| Validação | Resultado desta etapa |
| --- | --- |
| Comportamento, segurança, eventos JSON e isolamento em Node | 154 aprovados |
| Verificação das exportações reais | 1 aprovado |
| Compatibilidade estática | `node --check`, análise ECMAScript 5 e conferência das APIs documentadas |
| CloudFront Functions em DEVELOPMENT | Novo candidato pendente, 15 eventos versionados e Compute utilization a medir |
| HTTP, cache, reprodução e Range em produção | Pendentes de publicação autorizada |

A suíte completa passou em 155 casos, incluindo nove novos. O build público de desenvolvimento e o typecheck passaram. A comparação reutilizou a exportação anterior de main. O ESLint teve zero erros e quatro avisos em arquivos preexistentes. O Next.js informou a presença de dois lockfiles. Os testes em Node exercitam a lógica local. A medição e a execução no sandbox real ficam para DEVELOPMENT. A documentação pública direta da AWS retornou HTTP 403 no ambiente. Foram consultados os capítulos correspondentes no repositório oficial da AWS para formato de evento, recursos JavaScript, restrições, cotas e testes. [Documentação oficial arquivada](https://github.com/awsdocs/amazon-cloudfront-developer-guide/tree/main/doc_source)

## Nova homologação em DEVELOPMENT e rollback

Somente com autorização separada para a AWS. Preservar a configuração e as associações. Não avançar em caso de divergência inexplicada ou trabalho concorrente.

1. **Antes da primeira alteração na AWS**, obter autorização específica e capturar os bytes exatos da função em LIVE com `get-function --stage LIVE`. Guardar o arquivo fora do código candidato e registrar ETag, SHA-256, runtime e associação. Se o ETag ou hash for diferente do valor relatado, investigar o estado atual antes de prosseguir. Repetir a captura completa para DEVELOPMENT, incluindo seu código anterior em arquivo separado. Registrar a linha de base HTTP e verificar os dois ETags novamente antes de escrever.
2. Se o código já for idêntico, dispensar a escrita. Caso contrário, carregar os bytes do candidato na função existente, somente em DEVELOPMENT, com o ETag vigente dessa etapa como precondição. Conferir novamente hash, runtime e ETag do candidato armazenado.
3. Usar os [eventos JSON](events/) no console ou em `TestFunction` com `--stage DEVELOPMENT`, o ETag atual dessa etapa e `--event-object fileb://<arquivo.json>`. Reexecutar também os 82 casos externos com o comparador ajustado. Conferir erros, saída efetiva e Compute utilization de cada evento. Rejeitar erros mesmo abaixo de 50%, avaliar acima de 50% e exigir revisão a partir de 80%. Revalidar LIVE e repetir a linha de base HTTP. Para desfazer somente a atualização em DEVELOPMENT, restaurar seu próprio backup com If-Match após excluir alterações concorrentes e conferir os bytes novamente.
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
