FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --workspaces=false && npm cache clean --force
COPY services/worker/src/parse-media.mjs ./services/worker/src/parse-media.mjs
USER 65532:65532
ENTRYPOINT ["node", "--max-old-space-size=256", "/app/services/worker/src/parse-media.mjs"]
