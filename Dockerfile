FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.server.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build

FROM node:24-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4173
ENV AGENT_DOCS_DB=/data/agent-docs.db

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force && mkdir -p /data /backups && chown node:node /data /backups

COPY --from=builder /app/dist ./dist

USER node
EXPOSE 4173

CMD ["node", "dist/server/server/index.js"]
