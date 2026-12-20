# Nerlo: the API, realtime and web client on one port (4000).
# Everything worth keeping (database, uploads, secret key, desktop downloads, backups) lives in /data.
#   docker build -t nerlo . && docker run -p 4000:4000 -v nerlo-data:/data nerlo
# Home-server setup (Docker + Cloudflare Tunnel): deploy/docker/README.md

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund --include-workspace-root -w @nerlo/shared -w @nerlo/server -w @nerlo/web
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production NERLO_DATA_DIR=/data NERLO_PORT=4000
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
RUN npm ci --omit=dev --no-audit --no-fund -w @nerlo/shared -w @nerlo/server && npm cache clean --force
# the server runs from TypeScript source (Node type stripping)
COPY packages/shared packages/shared
COPY apps/server/src apps/server/src
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+process.env.NERLO_PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "apps/server/src/index.ts"]
