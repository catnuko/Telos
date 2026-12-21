# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.3.4 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY scripts ./scripts
COPY src ./src
RUN pnpm build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git python3 bash chromium \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable && corepack prepare pnpm@12.3.4 --activate

ENV NODE_ENV=production \
    TELOS_HOST=0.0.0.0 \
    TELOS_PORT=8787 \
    TELOS_HOME=/data/home \
    TELOS_WORKSPACE=/data/workspace \
    TELOS_BROWSER_BIN=/usr/bin/chromium

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts && pnpm store prune

RUN mkdir -p /data/home /data/workspace && chown -R node:node /data /app
COPY --from=builder --chown=node:node /app/dist ./dist

USER node
EXPOSE 8787
VOLUME ["/data/home", "/data/workspace"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://localhost:' + (process.env.TELOS_PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/daemon.js"]
