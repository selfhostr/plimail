# syntax=docker/dockerfile:1.29@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183

# Plimail push relay, from the root of the repository:
#   docker build -f apps/push-relay/Dockerfile -t plimail-push-relay .

# Base pinned by digest; bump the tag and the digest together.
FROM rust:1-alpine@sha256:0cce0a5e0e8ba67b455257a3a02a1d99005f382748789d6464460028810f1627 AS build
# aws-lc-rs (TLS, tokens) and SQLite are C.
RUN apk add --no-cache musl-dev gcc make
WORKDIR /build
# The dependencies first, on empty sources: their layer survives any change to the relay itself.
COPY apps/push-relay/Cargo.toml apps/push-relay/Cargo.lock ./
RUN mkdir src && touch src/lib.rs && echo 'fn main() {}' > src/main.rs \
 && cargo build --release --locked
COPY apps/push-relay/src src
RUN touch src/lib.rs src/main.rs \
 && cargo build --release --locked \
 && strip target/release/plimail-push-relay
COPY apps/push-relay/notices.sh ./
RUN sh notices.sh > THIRD_PARTY_LICENSES \
 && mkdir /data && chown 65532:65532 /data

# The binary and the TLS roots, nothing else. 65532 is also the user of the relay it replaces: both can open the
# same database.
FROM scratch
ARG REVISION=
LABEL org.opencontainers.image.source=https://github.com/selfhostr/plimail \
      org.opencontainers.image.licenses=MIT \
      org.opencontainers.image.revision=$REVISION
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /build/target/release/plimail-push-relay /plimail-push-relay
COPY --from=build /build/THIRD_PARTY_LICENSES /licenses/
COPY LICENSE /licenses/
COPY --from=build --chown=65532:65532 /data /data
USER 65532:65532
ENV PORT=3001 RELAY_DB=/data/relay.sqlite
VOLUME /data
EXPOSE 3001
ENTRYPOINT ["/plimail-push-relay"]
