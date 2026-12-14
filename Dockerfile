# MCP da Vindi em modo HTTP, para o n8n e outros clientes remotos.
# A chave da Vindi e o token NÃO entram na imagem: passe por variáveis de ambiente
# (ou pelo cofre de segredos da plataforma) ao rodar o container.
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY LICENSE-TERCEIROS.md ./

# Escuta em todas as interfaces dentro do container; a porta pública é definida na plataforma.
ENV MCP_TRANSPORTE=http \
    MCP_HOST=0.0.0.0 \
    MCP_PORTA=3000 \
    VINDI_ENV_ARQUIVO=nenhum \
    VINDI_LOG_AUDITORIA=/app/logs/auditoria-vindi.jsonl

RUN mkdir -p /app/logs && chown -R node:node /app
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/index.js"]
