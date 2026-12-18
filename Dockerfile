# syntax=docker/dockerfile:1.29@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# Bases pinned by digest; bump the tag and the digest together.
ARG NODE_IMAGE=node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
# The runtime takes only the node binary from NODE_IMAGE, so it must be the Alpine release that image is built on.
ARG ALPINE_IMAGE=alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

# The build output is plain JavaScript, so it is built once on the build machine and not under emulation.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS base
RUN npm i -g pnpm@12.25.1
WORKDIR /repo

# Dependencies: keyed on the lockfile alone (pnpm fetch), then linked offline once the package.json files exist.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store pnpm fetch
COPY --parents package.json pnpm-lock.yaml pnpm-workspace.yaml apps/*/package.json packages/*/package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store pnpm install --offline --frozen-lockfile

# tsdown inlines every dependency into dist/, so the runtime needs no node_modules at all. The SBOM scans this
# stage too, because the bundled packages are invisible in the final image.
FROM deps AS build
ARG BUILDKIT_SBOM_SCAN_STAGE=true
COPY tsconfig.base.json ./
COPY apps apps
COPY packages packages
COPY scripts/licenses.mjs scripts/
RUN pnpm build
# The notices of every bundled package (server and web app), with the source of the exact version for the MPL
# and LGPL ones. Fails on a license outside the allowlist of scripts/licenses.mjs.
RUN node scripts/licenses.mjs notices THIRD_PARTY_LICENSES @plimail/api @plimail/web

# The web app (apps/web): static files, so also built once on the build machine. Its workspace packages export
# their TypeScript source and need no build of their own.
FROM deps AS web-build
COPY tsconfig.base.json ./
COPY apps/web apps/web
COPY packages packages
RUN pnpm --filter @plimail/web build

# Push relay (apps/push-relay): its own image, `docker build --target push-relay`. Not part of the main image.
FROM deps AS relay-build
COPY tsconfig.base.json ./
COPY apps/push-relay apps/push-relay
COPY scripts/licenses.mjs scripts/
RUN pnpm --filter @plimail/push-relay build \
 && node scripts/licenses.mjs notices THIRD_PARTY_LICENSES @plimail/push-relay

FROM ${NODE_IMAGE} AS push-relay
ENV NODE_ENV=production PORT=3001 RELAY_DB=/data/relay.sqlite
WORKDIR /app
COPY --from=relay-build /repo/apps/push-relay/dist/relay.mjs ./relay.mjs
COPY --from=relay-build /repo/THIRD_PARTY_LICENSES ./
COPY LICENSE ./
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD wget -qO- http://127.0.0.1:3001/health >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "relay.mjs"]

# OAuth relay (apps/oauth-relay): its own image, `docker build --target oauth-relay`. No volume: state is in memory.
FROM deps AS oauth-relay-build
COPY tsconfig.base.json ./
COPY apps/oauth-relay apps/oauth-relay
COPY scripts/licenses.mjs scripts/
RUN pnpm --filter @plimail/oauth-relay build \
 && node scripts/licenses.mjs notices THIRD_PARTY_LICENSES @plimail/oauth-relay

FROM ${NODE_IMAGE} AS oauth-relay
ENV NODE_ENV=production PORT=3002
WORKDIR /app
COPY --from=oauth-relay-build /repo/apps/oauth-relay/dist/oauth-relay.mjs ./relay.mjs
COPY --from=oauth-relay-build /repo/THIRD_PARTY_LICENSES ./
COPY LICENSE ./
USER node
EXPOSE 3002
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s CMD wget -qO- http://127.0.0.1:3002/health >/dev/null || exit 1
CMD ["node", "relay.mjs"]

FROM ${NODE_IMAGE} AS node

# The runtime is Alpine with the node binary and nothing else of the node image: no npm, yarn or corepack,
# whose bundled packages would only add size and advisories. `apk upgrade` takes the Alpine security fixes
# published since the pinned digest.
FROM ${ALPINE_IMAGE}
# Unpinned apk versions: Alpine drops superseded package versions, so a pin would break the build.
# hadolint ignore=DL3018
RUN apk upgrade --no-cache \
 && apk add --no-cache libstdc++ tini \
 && addgroup -S -g 1000 plimail \
 && adduser -S -D -H -h /app -u 1000 -G plimail plimail
COPY --from=node /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=web-build /repo/apps/web/dist ./public
COPY --from=build /repo/apps/api/dist/*.mjs ./dist/
COPY --from=build /repo/apps/api/dist/baseline.sql ./dist/
COPY --from=build /repo/THIRD_PARTY_LICENSES ./
COPY LICENSE ./
# Read-only at run time: the code is root's and the process writes nothing to disk, so `read_only: true` works.
USER 1000:1000
EXPOSE 3000
# Anonymous /api/health answers 200 once the server listens (migrations run before that).
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --start-interval=2s \
  CMD ["/bin/sh", "-c", "wget -q -O /dev/null \"http://127.0.0.1:${PORT}/api/health\" || exit 1"]
# tini as PID 1 forwards SIGTERM to node, which runs the graceful stop, and reaps zombies.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.mjs"]
