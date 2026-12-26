# SPDX-License-Identifier: LGPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 Loop Lore Contributors

# Multi-stage build: deps → frontend build → slim runtime.
# Build:  docker build -t loop-lore:latest .
# Run:    see deploy/docker-compose.yml (Caddy TLS + app + Postgres)
#
# Deliberately NO `ENV NODE_ENV=production` here: the image must stay
# login-capable over plain HTTP for proxy-less local docker runs. The
# cookie Secure flag is enabled per-deployment via LL_COOKIE_SECURE=true
# (set in deploy/docker-compose.yml behind Caddy) — see
# src/routes/auth/shared.ts::setTokenCookie decision matrix.

FROM oven/bun:1 AS deps
WORKDIR /app
# `giwt` is a git dependency — bun install needs git + CA certs
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json bun.lock bunfig.toml ./
# Workspace manifests first: bun install links packages/* workspaces, and
# src/ imports @loop-lore/* — without these the install cannot resolve them.
COPY packages/core/package.json ./packages/core/package.json
COPY packages/assets/package.json ./packages/assets/package.json
COPY packages/i18n/package.json ./packages/i18n/package.json
COPY packages/plugins/package.json ./packages/plugins/package.json
# Bun resolves @/* and @loop-lore/* directory subpaths via tsconfig paths
# (tsconfig.json extends tsconfig.backend.json) — ship both or runtime
# resolution falls back to the wildcard exports map and misses index dirs.
COPY tsconfig.json tsconfig.backend.json ./
RUN bun install --frozen-lockfile

FROM deps AS build
COPY scripts ./scripts
COPY src ./src
COPY packages ./packages
RUN bun run build:frontend

FROM oven/bun:1-debian-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates openssl poppler-utils tesseract-ocr \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# git: bun install --production resolves the giwt git dependency.
# openssl: dev self-signed cert fallback in src/config/cert.ts (unused
# behind Caddy, harmless to have present).
# poppler-utils + tesseract-ocr: RAG PDF text extraction / OCR fallback
# (src/rag/ingest/extract.ts probes them at runtime; missing = loud reject).
COPY package.json bun.lock bunfig.toml ./
COPY packages/core/package.json ./packages/core/package.json
COPY packages/assets/package.json ./packages/assets/package.json
COPY packages/i18n/package.json ./packages/i18n/package.json
COPY packages/plugins/package.json ./packages/plugins/package.json
COPY tsconfig.json tsconfig.backend.json ./
RUN bun install --frozen-lockfile --production
COPY --from=build /app/dist/public ./dist/public
COPY src ./src
COPY packages ./packages
# Plugin loader disk-scans plugins/{core,community,local} relative to the
# packages/plugins module (loader.ts PLUGIN_DIRS); absent dirs are skipped,
# so ship them to keep bundled plugins loadable in the image.
COPY plugins ./plugins
RUN mkdir -p /app/loop-lore-data && chown -R bun:bun /app
USER bun
EXPOSE 3000
CMD ["bun", "run", "src/server/index.ts"]
