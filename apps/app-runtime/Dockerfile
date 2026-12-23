FROM node:24-alpine
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY LICENSE NOTICE.md ./
COPY apps/web/public/brand/amate-tokens.css ./apps/web/public/brand/
COPY apps/web/public/brand/fonts/ ./apps/web/public/brand/fonts/
COPY apps/app-runtime/package.json apps/app-runtime/package.json
RUN --mount=type=cache,target=/pnpm/store corepack enable && pnpm install --store-dir /pnpm/store --frozen-lockfile --prod --ignore-scripts --filter @amate/app-runtime
WORKDIR /app/apps/app-runtime
COPY apps/app-runtime/server.mjs apps/app-runtime/origins.mjs apps/app-runtime/bootstrap.js ./
USER node
ENV AMATE_APP_BIND=0.0.0.0
EXPOSE 3081
CMD ["node", "server.mjs"]
