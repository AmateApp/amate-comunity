# syntax=docker/dockerfile:1
ARG RUNTIME_BASE=base
FROM node:24-bookworm-slim AS base
WORKDIR /app
COPY LICENSE NOTICE.md ./
ENV NEXT_TELEMETRY_DISABLED=1 KNOWLEDGE_MODEL_REVISION=2c4055b12046f11709e9df2c122e59ffbdc2f900
COPY infra/containers/runtime.mjs /app/runtime.mjs
COPY infra/containers/maintenance.mjs /app/maintenance.mjs

COPY infra/containers/database.mjs /app/database.mjs
COPY infra/containers/database.mjs /app/infra/containers/database.mjs

FROM ${RUNTIME_BASE} AS packages
RUN npm install --global pnpm@10.30.2
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/web/package.json apps/web/package.json
COPY apps/app-runtime/package.json apps/app-runtime/package.json
COPY apps/collab/package.json apps/collab/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/editor/package.json packages/editor/package.json
COPY packages/storage/package.json packages/storage/package.json

FROM packages AS collaboration
RUN --mount=type=cache,id=amate-pnpm,target=/pnpm/store pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --filter @amate/collab...
COPY tsconfig.base.json ./
COPY packages/db packages/db
COPY packages/editor packages/editor
COPY apps/collab apps/collab
COPY infra/containers/migrate.mjs packages/db/migrate.mjs
WORKDIR /app/apps/collab
USER node
ENV NODE_ENV=production
EXPOSE 1234
CMD ["node","--import","/app/runtime.mjs","--import","tsx","src/index.ts"]

FROM packages AS build
RUN --mount=type=cache,id=amate-pnpm,target=/pnpm/store pnpm install --store-dir /pnpm/store --frozen-lockfile --filter @amate/web... --filter amate
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/app-runtime/origins.mjs apps/app-runtime/origins.d.mts apps/app-runtime/
COPY apps/web apps/web
ENV AMATE_STANDALONE=1
ARG KNOWLEDGE_EMBEDDINGS
RUN mkdir -p apps/web/.models && pnpm --filter @amate/web build

FROM ${RUNTIME_BASE} AS web
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/apps/web/.next/standalone/ ./
WORKDIR /app/apps/web
COPY --from=build --chown=node:node /app/apps/web/.next/static .next/static
COPY --from=build --chown=node:node /app/apps/web/public public
COPY --from=build --chown=node:node /app/apps/web/.models .models
USER node
EXPOSE 3000
CMD ["node","--import","/app/runtime.mjs","server.js"]
