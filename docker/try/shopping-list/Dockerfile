# FOR TRYING ONLY. The Family Shopping example app (examples/shopping-list)
# for the try setup: built with its own lockfile, so with @cromdb/client
# and @cromdb/vue as published on npm, then served as static files by
# nginx. compose.yaml, one folder up, builds it with the example's folder
# as the context and runs two copies of it, one for each server.

FROM node:24.24.0-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.ts tsconfig.json ./
COPY public public
COPY src src
RUN npm run build

FROM nginx:1.31.11-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY --from=try nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=try --chmod=755 server-address.sh /docker-entrypoint.d/40-server-address.sh
