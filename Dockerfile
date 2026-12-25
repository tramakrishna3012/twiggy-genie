# syntax=docker/dockerfile:1.7
# Twiggy Genie: single-port production image (web UI + /api + /v1 + /mcp on :3000).
#
#   docker build -t twiggy-genie .
#   docker run -p 3000:3000 -v twiggy-data:/app/data --env-file .env twiggy-genie

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS base
WORKDIR /app
ENV npm_config_update_notifier=false \
    npm_config_fund=false \
    npm_config_audit=false

# ---- deps: full install (dev deps are needed to build the UI). The toolchain is only a fallback for
#      better-sqlite3 when no prebuilt binary matches the platform.
FROM base AS deps
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/commerce-api/package.json apps/commerce-api/
COPY apps/mcp-server/package.json apps/mcp-server/
COPY apps/genie-bff/package.json apps/genie-bff/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN --mount=type=cache,target=/root/.npm npm ci

# ---- build: compile the React UI into apps/web/dist, then drop dev dependencies.
FROM deps AS build
COPY . .
RUN npm run build \
 && npm prune --omit=dev \
 && rm -rf apps/web/src apps/*/tests packages/*/tests

# ---- runtime
FROM base AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_PATH=/app/data/twiggy.db
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3000
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--import", "tsx", "apps/server/src/index.ts"]
