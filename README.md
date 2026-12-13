# Xtream Web Player

Player web IPTV compatível com a API Xtream Codes (Canais ao Vivo, Filmes e Séries), com painel administrativo, suporte multi-servidor, integração oficial com a **Sigma Reseller API v1** (gerador de teste grátis, criação de contas, renovação, cortesia e relatórios), PWA e deploy via Dockerfile no EasyPanel.

## Deploy no EasyPanel (GitHub + Dockerfile)

1. Crie um serviço **App** no EasyPanel apontando para este repositório GitHub com método de build **Dockerfile**.
2. Em **Storage / Mounts**, adicione um **Volume Mount**:
   - **Mount Path:** `/data`
3. Em **Environment**, configure:
   - `ADMIN_PASSWORD=sua-senha-forte` (opcional — se vazio, permite criar a senha no primeiro acesso em `/admin`).
   - `DATA_DIR=/data`
   - `SIGMA_API_TOKEN=seu-token-da-api-sigma` *(opcional — habilita a aba Revenda Sigma no `/admin`, gerador de teste grátis e link de renovação no player)*.
   - `SIGMA_API_BASE_URL=https://pmega.site/api/reseller-api/v1` *(opcional — já é o padrão)*.
4. A porta do container é `80` e o endpoint de healthcheck é `/api/health`.

## Escopos recomendados para o Token Sigma

Ao gerar seu token na página **Integrações → Reseller API** do painel Sigma, marque apenas os escopos necessários:

- `me.read`, `servers.read`, `packages.read`
- `customers.read`, `customers.create`, `customers.renew`, `customers.courtesy-days`, `customers.change-package`, `customers.change-connections`, `customers.resync`, `customers.delete`
- `reports.customers-count`, `reports.expiring`

*(Webhooks são gerenciados diretamente no painel Sigma, não pelo token da Reseller API.)*
