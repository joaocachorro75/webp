# WebPlayer Xtream API - Dockerfile (EasyPanel Ready)
FROM node:20-alpine

# Dependencias de sistema para build de modulos nativos e healthcheck
RUN apk add --no-cache python3 make g++ sqlite sqlite-dev wget

WORKDIR /app

# Copiar manifestos de pacotes (funciona com ou sem package-lock.json no GitHub)
COPY package*.json ./

# Instalar dependencias de forma resiliente
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

# Copiar codigo fonte
COPY . .

# Build de producao do frontend
RUN npm run build

# Diretorio persistente para configuracoes, servidores e uploads
RUN mkdir -p /data/uploads
VOLUME /data

# Porta 80 (padrao EasyPanel)
EXPOSE 80

# Variaveis de ambiente (defina ADMIN_PASSWORD no painel do EasyPanel)
ENV NODE_ENV=production
ENV PORT=80
ENV DATA_DIR=/data

# Healthcheck para monitoramento no EasyPanel / Docker
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1

# Iniciar servidor em producao
CMD ["npm", "run", "start"]
