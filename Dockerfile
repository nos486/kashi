# Kashi LAN server image: the Node server, the built web app and a Chromium for the server browser.
#   docker build -t kashi .
#   docker run -p 8080:8080 -v kashi-data:/data kashi

# ---- build
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY apps/server-cf/package.json apps/server-cf/
# Only the workspaces the image needs (skips wrangler/workerd).
RUN npm ci --no-audit --no-fund -w @kashi/core -w @kashi/web -w @kashi/server
COPY tsconfig.base.json ./
COPY packages/core packages/core
COPY apps/web apps/web
COPY apps/server apps/server
RUN npm run build -w @kashi/web && npm run build -w @kashi/server

# ---- runtime
FROM node:22-alpine
ARG VERSION=dev
ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    WEB_DIR=/app/web \
    KASHI_VERSION=$VERSION
WORKDIR /app
# Chromium for the server browser (pages rendered on the server and sent to the screens as pictures),
# with fonts for Latin, Persian/Arabic and emoji. Set KASHI_BROWSER=off to disable it.
RUN apk add --no-cache chromium font-noto font-noto-arabic font-noto-emoji \
 && npm install --omit=dev --no-audit --no-fund --no-package-lock puppeteer-core@24.43.1 \
 && npm cache clean --force
COPY --from=build /app/apps/server/dist/server.mjs ./server.mjs
COPY --from=build /app/apps/web/dist ./web
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/api/info >/dev/null || exit 1
LABEL org.opencontainers.image.title="Kashi" \
      org.opencontainers.image.description="Turn the monitors of many PCs into one synchronized video wall" \
      org.opencontainers.image.source="https://github.com/nos486/kashi" \
      org.opencontainers.image.licenses="MIT"
CMD ["node", "server.mjs"]
