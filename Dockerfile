FROM node:24-bookworm AS source
WORKDIR /build
COPY . .
RUN npm run source

FROM rust:1-bookworm AS reader
WORKDIR /build
RUN rustup target add wasm32-unknown-unknown
COPY . .
RUN cargo build --release --locked -p plotema-reader --target wasm32-unknown-unknown

FROM node:24-bookworm AS web
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
COPY --from=reader /build/target/wasm32-unknown-unknown/release/plotema_reader.wasm ./target/wasm32-unknown-unknown/release/
RUN node scripts/build-reader.mjs --prebuilt && npm run build:ui

FROM rust:1-bookworm AS server
WORKDIR /build
COPY . .
RUN cargo build --locked --release -p plotema-server -p plotema-core --bin plotema-server --bin plotema-backup --bin plotema-script

FROM debian:bookworm-slim
WORKDIR /app
RUN install -d -o 10001 -g 10001 -m 0700 /data /auth /backups
COPY --from=server /build/target/release/plotema-server /usr/local/bin/plotema-server
COPY --from=server /build/target/release/plotema-backup /usr/local/bin/plotema-backup
COPY --from=server /build/target/release/plotema-script /usr/local/bin/plotema-script
COPY --from=source /build/target/source.tar.gz ./
COPY --from=web /build/dist ./dist
ENV PLOTEMA_SOURCE=/app/source.tar.gz PLOTEMA_BIND=0.0.0.0:8787 PLOTEMA_DB=/data/plotema.sqlite3 PLOTEMA_PASSWORD_HASH_FILE=/auth/workspace.phc
USER 10001:10001
EXPOSE 8787
ENTRYPOINT ["plotema-server"]
