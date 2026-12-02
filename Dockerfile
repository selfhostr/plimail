# syntax=docker/dockerfile:1.7-labs
FROM node:22-alpine AS base
RUN npm i -g pnpm@12.25.1
WORKDIR /repo

# Dependencies: keyed on the lockfile alone (pnpm fetch), then linked offline once the package.json files exist.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store pnpm fetch
COPY --parents package.json pnpm-lock.yaml pnpm-workspace.yaml apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store pnpm install --offline --frozen-lockfile

FROM deps AS build
COPY tsconfig.base.json ./
COPY apps apps
COPY packages packages
RUN pnpm build

# Push relay (apps/push-relay): its own image, `docker build --target push-relay`. Not part of the main image.
FROM deps AS relay-build
COPY tsconfig.base.json ./
COPY apps/push-relay apps/push-relay
RUN pnpm --filter @plimail/push-relay build

FROM node:22-alpine AS push-relay
ENV NODE_ENV=production PORT=3001 RELAY_DB=/data/relay.sqlite
WORKDIR /app
COPY --from=relay-build /repo/apps/push-relay/dist/relay.mjs ./relay.mjs
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD wget -qO- http://127.0.0.1:3001/health >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "relay.mjs"]

# The built web app comes from the previous image; the frontend does not change, so this layer stays cached.
FROM ghcr.io/laupernoe/plimail:latest AS frontend

FROM node:22-alpine
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=frontend /app/public ./public
COPY --from=build /repo/apps/api/dist/*.mjs ./dist/
COPY --from=build /repo/apps/api/dist/baseline.sql ./dist/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "dist/server.mjs"]
