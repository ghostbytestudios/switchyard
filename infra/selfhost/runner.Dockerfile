FROM rust:1-bookworm AS build
WORKDIR /src
COPY backend/runner-rs backend/runner-rs
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/backend/runner-rs/target \
    --mount=type=secret,id=ca_bundle,required=false \
    if [ -f /run/secrets/ca_bundle ]; then export CARGO_HTTP_CAINFO=/run/secrets/ca_bundle; fi; \
    cargo build --release --locked --manifest-path backend/runner-rs/Cargo.toml \
    && cp backend/runner-rs/target/release/switchyard-runner /usr/local/bin/switchyard-runner

FROM node:24-bookworm-slim AS node

FROM python:3.12-slim-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=build /usr/local/bin/switchyard-runner /usr/local/bin/switchyard-runner
RUN mkdir -p /work /cache && chmod 711 /work && chmod 755 /cache
ENV PORT=8788 RUNNER_WORK_DIR=/work RUNNER_CACHE_DIR=/cache PIP_ROOT_USER_ACTION=ignore NPM_CONFIG_UPDATE_NOTIFIER=false
EXPOSE 8788
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=6 CMD ["switchyard-runner", "--health"]
CMD ["switchyard-runner"]
