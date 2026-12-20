# syntax=docker/dockerfile:1

# ---- build the React UI ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY shared ./shared
COPY web ./web
RUN npm run build

# ---- runtime: API + built UI, no dev dependencies ----
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/app.db
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY shared ./shared
COPY server ./server
COPY --from=build /app/web/dist ./web/dist
# The SQLite file lives in /data so it survives container upgrades (mount a volume there).
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
# One process only: live updates (SSE) are kept in memory, so do not run several replicas.
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/openapi.json').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["npx", "tsx", "server/index.ts"]
