FROM node:24-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages/db/package.json packages/db/package.json
COPY packages/editor/package.json packages/editor/package.json
COPY apps/collab/package.json apps/collab/package.json
RUN pnpm install --frozen-lockfile --filter @amate/collab... --prod
COPY tsconfig.base.json LICENSE NOTICE.md ./
COPY packages/db packages/db
COPY packages/editor packages/editor
COPY apps/collab apps/collab
WORKDIR /app/apps/collab
USER node
EXPOSE 1234
CMD ["node", "--import", "tsx", "src/index.ts"]
