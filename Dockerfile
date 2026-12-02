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
