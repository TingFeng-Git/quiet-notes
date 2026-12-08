FROM node:24-alpine AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:24-alpine

WORKDIR /app
# Production dependencies only, plus tsx (the server runs from TypeScript).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
  && npm install --no-save --no-audit --no-fund tsx@4.23.15

COPY --from=builder /app/dist ./dist
COPY server ./server
COPY shared ./shared
COPY cloudflare/qiniu ./cloudflare/qiniu
COPY scripts ./scripts

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    VAULT_PATH=/data/notes

VOLUME ["/data/notes"]
EXPOSE 3000

CMD ["node", "--import", "tsx", "server/index.ts"]
