FROM node:24-bookworm-slim
WORKDIR /srv
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir -p /ipc /data && chown node:node /ipc /data
COPY server.mjs ./
USER node
CMD ["node", "server.mjs"]
