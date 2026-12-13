# syntax=docker/dockerfile:1.7
FROM rust:1-bookworm AS builder

WORKDIR /src
RUN apt-get update \
    && apt-get install -y --no-install-recommends cmake pkg-config git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
COPY modules ./modules

RUN --mount=type=cache,target=/usr/local/cargo/registry,id=erp-cargo-reg \
    --mount=type=cache,target=/usr/local/cargo/git,id=erp-cargo-git \
    --mount=type=cache,target=/src/target,id=erp-cargo-target \
    cargo build --locked --release --bin ovf-erp-server \
    && mkdir -p /out \
    && cp /src/target/release/ovf-erp-server /out/ovf-erp-server

FROM debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl rclone \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home --shell /usr/sbin/nologin ovf \
    && mkdir -p /var/lib/ovf/blobs /app/modules \
    && chown -R ovf:ovf /var/lib/ovf /app

WORKDIR /app
COPY --from=builder /out/ovf-erp-server /usr/local/bin/ovf-erp-server
COPY --chown=ovf:ovf modules /app/modules

USER ovf

ENV OVF_ENV=production \
    OVF_BIND_ADDR=0.0.0.0:8080 \
    OVF_BLOB_DIR=/var/lib/ovf/blobs

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/ovf-erp-server"]
