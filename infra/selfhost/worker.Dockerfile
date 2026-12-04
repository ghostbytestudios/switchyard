FROM rust:1-bookworm AS build
WORKDIR /src
COPY backend/engine-rs backend/engine-rs
COPY backend/keyvault-rs backend/keyvault-rs
COPY backend/worker-rs backend/worker-rs
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/backend/worker-rs/target \
    --mount=type=secret,id=ca_bundle,required=false \
    if [ -f /run/secrets/ca_bundle ]; then export CARGO_HTTP_CAINFO=/run/secrets/ca_bundle; fi; \
    cargo build --release --locked --manifest-path backend/worker-rs/Cargo.toml \
    && cp backend/worker-rs/target/release/switchyard-worker /usr/local/bin/switchyard-worker

FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /usr/local/bin/switchyard-worker /usr/local/bin/switchyard-worker
ENV PORT=8787
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=6 CMD ["switchyard-worker", "--health"]
CMD ["switchyard-worker"]
