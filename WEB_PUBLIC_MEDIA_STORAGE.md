# Armazenamento de mídias do site público

## Arquitetura e reserva

O workflow de produção roda em push para `main`. Configura Node.js 24, instala dependências e exporta o site estático em `web/out/`. Usa OIDC com a role `GitHubActionsDeployMcOsPapasSiteRole` para sincronizar o bucket `mcospapas-site-prod` em `us-east-1`, aplicar cabeçalhos aos arquivos estáticos e invalidar `/*` na distribuição CloudFront existente. Esses dados vêm da configuração do repositório. [Workflow](.github/workflows/deploy-aws.yml)

A chave exata `media-publica` e o prefixo `media-publica/` são reservados para mídias públicas carregadas diretamente no S3 por uma identidade autorizada para essa operação. Originais privados, evidências, backups e mídias administrativas usam seus próprios fluxos de armazenamento. O portal administrativo tem um ciclo independente e a compatibilidade futura depende da revisão da arquitetura e das permissões de cada ambiente. [Arquitetura administrativa](ADMIN_ARCHITECTURE.md)

## Vídeos Full HD da etapa 03.04

Os quatro MP4 já enviados ao S3 somam 673,2 MB. As galerias usam URLs absolutas em `https://mcospapas.com.br/` para acessar o CloudFront também em desenvolvimento e homologação. A publicação da alteração no site depende de revisão, integração e deploy.

- `media-publica/brasilia/eventos/posse-diretoria-2026-12-05/video-01-v1.mp4`
- `media-publica/brasilia/eventos/posse-diretoria-2026-12-05/video-02-v1.mp4`
- `media-publica/brasilia/filantropia/centro-espirita-andre-luiz-2026/video-03-v1.mp4`
- `media-publica/brasilia/filantropia/centro-espirita-andre-luiz-2026/video-05-v1.mp4`

A galeria da posse usa os vídeos 01 e 02. A página de Filantropia e a galeria da Regional Brasília compartilham os vídeos 03 e 05 do Centro Espírita André Luiz. Os pôsteres continuam locais. O modal exibe apenas o vídeo selecionado, com `preload="none"` para os quatro MP4 e sem reprodução automática. A troca de item ou o fechamento interrompe a reprodução.

A exportação estática contém apenas as URLs dos novos vídeos. Os MP4 anteriores permanecem em `web/public/images/` para permitir a reversão das referências.

## Proteções do deploy

A barreira após o build falha antes da configuração das credenciais se `web/out/media-publica` existir, inclusive como link simbólico quebrado. Remova a origem do conflito e gere uma nova exportação.

O `aws s3 sync --delete` exclui da sincronização a chave `media-publica` e `media-publica/*`. A AWS CLI também exclui da remoção os objetos que correspondem a esses filtros. As cópias recursivas de HTML, TXT e assets aplicam as mesmas exclusões depois de todas as inclusões, pois o último filtro aplicável prevalece. Chaves como `media-publica-old/arquivo.mp4` permanecem sob o deploy estático. A invalidação existente pode renovar o cache da mídia no CloudFront. Ela opera no cache, sem escrever nos objetos do S3. [AWS CLI sync](https://docs.aws.amazon.com/cli/latest/reference/s3/sync.html) · [Filtros da AWS CLI](https://docs.aws.amazon.com/cli/latest/reference/s3/index.html#use-of-exclude-and-include-filters)

## Proposta de proteção IAM

Após aprovação específica, revisar as políticas efetivas e adicionar a seguinte negação explícita à política de permissões da role de deploy. O escopo cobre somente os dois recursos reservados, sem conceder permissões ou mudar a relação de confiança OIDC. A negação cobre criação, substituição, remoção de versões e alterações de ACL, tags, retenção e recuperação que possam afetar os objetos. Ela também impede que essa role aborte uploads multipart pendentes no prefixo.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyDeployWritesToExternalPublicMedia",
      "Effect": "Deny",
      "Action": [
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:DeleteObjectVersion",
        "s3:PutObjectAcl",
        "s3:PutObjectVersionAcl",
        "s3:PutObjectTagging",
        "s3:DeleteObjectTagging",
        "s3:PutObjectVersionTagging",
        "s3:DeleteObjectVersionTagging",
        "s3:PutObjectRetention",
        "s3:PutObjectLegalHold",
        "s3:RestoreObject",
        "s3:AbortMultipartUpload"
      ],
      "Resource": [
        "arn:aws:s3:::mcospapas-site-prod/media-publica",
        "arn:aws:s3:::mcospapas-site-prod/media-publica/*"
      ]
    }
  ]
}
```

Confirmar que a role continua autorizada a publicar e remover artefatos estáticos fora da reserva. Verificar políticas do bucket e da role, acesso à origem pelo CloudFront, Lifecycle, versionamento, replicação, outras identidades com escrita e mecanismos de retenção. A regra proposta para a role de deploy não governa esses mecanismos.

## Ordem de implantação

1. Aprovar e integrar a proteção em `desenvolvimento`.
2. Promover seletivamente a proteção para `main`.
3. Confirmar o sucesso do deploy e da invalidação.
4. Revisar e aplicar as permissões pertinentes mediante autorização.
5. Homologar o prefixo com um objeto de teste autorizado.
6. Somente então enviar os vídeos definitivos.

Em rollback de conteúdo, preservar a versão protegida do workflow, mesmo que a release de conteúdo anterior seja restaurada.

## Homologação futura e operação

1. Com autorização, confirmar o bloqueio de acesso público direto ao bucket e a leitura privada da origem pelo CloudFront. Conferir os comportamentos de cache e origem que atendem o prefixo e o acesso HTTPS no domínio existente.
2. Usar um MP4 pequeno, autorizado e com chave de teste versionada. Com a identidade de upload aprovada, enviar com `Content-Type: video/mp4` e um `Cache-Control` compatível com a política de cache e a retirada planejada. Registrar tamanho em bytes, SHA-256, chave e URL. Conferir `Content-Length` do objeto e do GET completo.
3. Consultar a URL pública HTTPS. Fazer GET com `Range: bytes=0-1023` em um objeto maior que 1 KiB. Confirmar HTTP 206, `Content-Range: bytes 0-1023/<tamanho>` e `Content-Length: 1024`. Repetir com intervalo no meio do arquivo e cache aquecido. Confirmar `Content-Type` e `Cache-Control` no domínio público.
4. Confirmar que a role de deploy não pode escrever nem excluir a chave de teste segundo as permissões efetivas. Em deploy aprovado, comparar bytes, cabeçalhos e metadados do objeto antes e depois. Conferir publicação e remoção normais fora da reserva.
5. Ao integrar uma URL nas páginas, testar no navegador a reprodução, o avanço e o retrocesso e conferir que a primeira carga da página não solicita o MP4. Retestar depois da invalidação.

Para uploads definitivos, usar a identidade autorizada e uma chave nova por versão, por exemplo `video-01-v2.mp4`. Usar escrita condicional em chave ausente quando disponível e verificar SHA-256, tamanho, tipo e cache antes de referenciar a URL no código. Atualizações de bytes ou metadados usam outra chave. Para retirada, retirar as referências em release aprovada, confirmar as páginas e então remover a chave com autorização específica, respeitando retenção, versionamento e rollback. Invalidar a URL se houver necessidade de retirada imediata e confirmar o resultado no CloudFront.

## Validação e orçamento

Os quatro comandos S3 foram testados com AWS CLI 1.46.3 e Moto 5.2.7 em loopback, com credenciais sintéticas. O teste conferiu inventário, bytes, cabeçalhos, ETags, metadados e tags antes e depois, inclusive com entradas locais conflitantes. A distribuição da AWS CLI do runner, as políticas IAM e o comportamento real de origem, cache, Range e retenção precisam da homologação descrita acima.

A alteração tem custo incremental de infraestrutura previsto de **R$ 0,00**. O teto de **R$ 50,00 mensais** é global. Antes dos uploads, estimar e acompanhar armazenamento de versões e objetos de teste, volume de reprodução, solicitações Range, transferência, cache e recarga da origem após invalidações. Considerar franquias, câmbio, tributos e os demais serviços no cálculo. [Estimativa administrativa](ADMIN_COST_ESTIMATE.md)
