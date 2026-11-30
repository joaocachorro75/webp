# Xtream Web Player

Player web IPTV compatível com a API Xtream Codes (Canais ao Vivo, Filmes e Séries), com painel administrativo, suporte multi-servidor, PWA e deploy simplificado via Dockerfile no EasyPanel.

## Deploy no EasyPanel (GitHub + Dockerfile)

1. Crie um novo serviço **App** no EasyPanel apontando para este repositório GitHub com método de build **Dockerfile**.
2. Em **Environment**, configure:
   - `ADMIN_PASSWORD=sua-senha-forte` (opcional — caso não defina, o painel `/admin` exibirá um formulário para criar a senha no primeiro acesso).
   - `DATA_DIR=/data` (já configurado no `Dockerfile`).
3. Em **Mounts / Volumes**, monte um volume persistente em `/data` para manter servidores, logo/favicon e configurações entre deploys.
4. A porta padrão do container é `80` e o endpoint de healthcheck é `/api/health`.

## Desenvolvimento Local

```bash
npm install
npm run dev
```

- Player: `http://localhost:3000/`
- Painel Administrativo: `http://localhost:3000/admin`
