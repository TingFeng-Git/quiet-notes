FROM node:24-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    VAULT_PATH=/data/notes

VOLUME ["/data/notes"]
EXPOSE 3000

CMD ["node", "--import", "tsx", "server/index.ts"]
