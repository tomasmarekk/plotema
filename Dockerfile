FROM node:24-bookworm AS source
WORKDIR /build
COPY . .
RUN npm run source

FROM rust:1-bookworm AS workspace
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY src-tauri ./src-tauri

FROM workspace AS reader
RUN rustup target add wasm32-unknown-unknown
RUN cargo build --release --locked -p plotema-reader --target wasm32-unknown-unknown

FROM node:24-bookworm AS web
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY Cargo.lock LICENSE index.html theme.css tsconfig.json vite.config.ts ./
COPY scripts/build-reader.mjs scripts/rust.mjs ./scripts/
COPY crates/reader ./crates/reader
COPY crates/runtime ./crates/runtime
COPY public ./public
COPY src ./src
COPY --from=reader /build/target/wasm32-unknown-unknown/release/plotema_reader.wasm ./target/wasm32-unknown-unknown/release/
# Static files retain their checkout permissions when copied by Vite.
RUN node scripts/build-reader.mjs --prebuilt && npm run build:ui \
    && chmod -R u=rwX,go=rX dist

FROM workspace AS server
COPY public/fonts ./public/fonts
RUN cargo build --locked --release -p plotema-server -p plotema-core --bin plotema-server --bin plotema-backup --bin plotema-script

FROM debian:bookworm-slim
WORKDIR /app
RUN install -d -o 10001 -g 10001 -m 0700 /data /auth /backups
COPY --from=server /build/target/release/plotema-server /usr/local/bin/plotema-server
COPY --from=server /build/target/release/plotema-backup /usr/local/bin/plotema-backup
COPY --from=server /build/target/release/plotema-script /usr/local/bin/plotema-script
# Write Unix line endings even when the build context comes from a Windows checkout.
# The shared volume is the default only when no credentials were configured.
RUN printf '%s\n' \
    '#!/bin/sh' \
    'set -eu' \
    'if [ -z "${PLOTEMA_ACCOUNTS+x}${PLOTEMA_PASSWORD_HASH_FILE+x}${PLOTEMA_PASSWORD+x}" ]; then' \
    '  export PLOTEMA_PASSWORD_HASH_FILE=/auth/workspace.phc' \
    'fi' \
    'exec plotema-server "$@"' > /usr/local/bin/plotema-start \
    && chmod 0755 /usr/local/bin/plotema-start
COPY --from=web /build/dist ./dist
COPY --from=source /build/target/source.tar.gz ./
ENV PLOTEMA_SOURCE=/app/source.tar.gz PLOTEMA_BIND=0.0.0.0:8787 PLOTEMA_DB=/data/plotema.sqlite3
USER 10001:10001
EXPOSE 8787
ENTRYPOINT ["plotema-start"]
