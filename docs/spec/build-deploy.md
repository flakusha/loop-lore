<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Build & Deployment

## Philosophy: Minimum-Build Strive

The application aims to be:

1. **Easy to start locally** — one command, zero config for solo use
2. **Easy to distribute** — minimal dependencies, self-contained
3. **Easy to deploy** — same codebase works for solo and multi-user

## Local Development Setup

### Prerequisites

- [Bun](https://bun.sh) v1.0+
- Git

### Quick Start (Solo/Demo)

No external services are required by default: SQLite is created automatically. A frontend build step exists (`bun run dev` runs it) and Docker is optional — see below.

### Available Scripts

| Command              | Purpose                                                      |
| -------------------- | ------------------------------------------------------------ |
| `bun run dev`        | Build frontend bundles, then start dev server (`--watch`)    |
| `bun run start`      | Start production server                                      |
| `bun run tui`        | Start TUI interface                                          |
| `bun run build`      | Build frontend + server bundle + native + egui wasm          |
| `bun run db:migrate` | Run pending database migrations                              |
| `bun run db:reinit`  | Reinitialize the database (dev only)                         |
| `bun run lint`       | Lint TypeScript source (ESLint)                              |
| `bun run format`     | Check formatting (dprint)                                    |
| `bun run check`      | Run the parallel check gate suite                            |

## Build Process

### What Gets Built

The build pipeline has four stages (see the `build` script in `package.json`):

1. **Frontend** (`scripts/build-frontend.mjs`) — bundles JS entry points from
   `src/frontend/`, copies icons, compresses/copies HTML templates and static
   assets into `dist/public/`, and stamps the service worker
2. **Server** (`bun build src/server/index.ts --outdir dist --target bun`) —
   bundles the server entry into `dist/`
3. **Native** (Rust/cargo, optional) — native acceleration module
4. **Egui WASM** (Rust/cargo, optional) — egui frontend host build

### Build Command

```bash
bun run build
```

Steps:

1. Run the frontend build (`scripts/build-frontend.mjs`)
2. Bundle the server entry (`src/server/index.ts`) into `dist/`
3. Build the native acceleration module (Rust/cargo, optional)
4. Build the egui WASM host (Rust/cargo, optional)

### Development Mode

`bun run dev` runs the frontend build once (`scripts/build-frontend.mjs`), then
starts the server with Bun `--watch`:

- Server TS runs directly through Bun (no ahead-of-time compilation)
- Frontend JS bundles, HTML, and static assets are served from `dist/public/`
- Re-run `bun run build:frontend` after changing files under `src/frontend/`,
  `src/views/`, or `src/public/`

## Static Asset Pre-compression

All HTML, CSS, and JS files get compressed at build time. For each source file (e.g., `index.html`, `style.css`), three variants are produced in `dist/public/`:

1. Original — `index.html`
2. Gzip — `index.html.gz`
3. Brotli — `index.html.br`

Server checks `Accept-Encoding` header and serves the compressed variant directly (no on-the-fly compression).

Server checks `Accept-Encoding` and serves compressed variant directly (no on-the-fly compression).

## Distributed Deployment

### Option A: Single binary (simplest)

Single binary with embedded SQLite. No deps needed. Works on any Linux x64.

### Option B: Docker container

The canonical image is the repo-root `Dockerfile` (multi-stage: deps →
frontend build → `oven/bun:1-debian-slim` runtime, prod-only install,
non-root user, data volume at `/app/loop-lore-data`). Build and run:

```bash
docker build -t loop-lore:latest .
# See deploy/docker-compose.yml for the full stack (Caddy TLS + app; SQLite on app_data)
```

### Option C: Reverse proxy (multi-user production)

Production topology with three tiers:

1. **Caddy** (automatic HTTPS via ACME, security headers) receives client traffic
2. **Bun** (dynamic API routes, session management, WebSocket connections) processes application logic
3. **SQLite** (`bun:sqlite`, inside the app container on the `app_data` volume) stores all state — the runtime has no Postgres dialect; `db.type=postgres`/`db.url` are accepted by config but ignored

Caddy handles (see `deploy/Caddyfile` + `deploy/docker-compose.yml`):

- TLS termination with automatic issuance + renewal (no certbot, no cron)
- Security headers (HSTS, nosniff, frame options)
- gzip encoding
- WebSocket/SSE pass-through (`flush_interval -1`)

Required app env behind Caddy: `SERVER_TRUST_PROXY=1` (honor
`X-Forwarded-*`) and `SERVER_PUBLIC_ORIGIN=https://<domain>` (public
origin for federation nodeinfo + self-referential URLs). For trusted local
HTTPS use `deploy/Caddyfile.local` (`tls internal`, one-time
`caddy trust`).

For the full pre-flight list (secrets, registration/demo defaults, cookie `Secure`, HSTS, listener exposure, firewall), see [`ops/secure-startup.md`](../ops/secure-startup.md).

Bun handles:

- Dynamic API routes
- Session management
- WebSocket connections

SQLite handles:

- Persistent data (single file on the `app_data` volume)
- Concurrent writes (serialized by the one app process)
- Cross-session consistency

## Environment Configuration

See [`docs/spec/config-file-separation.md`](./config-file-separation.md) for full env reference.

## Documentation Hosting

The docs site is a VitePress build (`base: '/docs/'`) with mermaid
diagram rendering wired in:

| Command | Purpose |
| --- | --- |
| `bun run docs:dev` | VitePress dev server (hot reload) |
| `bun run docs:build` | Regenerate the OpenAPI spec + `reference/api.md`, then build static site to `docs/.vitepress/dist/` |
| `bun run docs:preview` | Preview the built site locally |
| `bun run mermaid:lint` | Parse-validate mermaid fence blocks in `docs/` and `.plan/` |

Mermaid fence blocks render client-side via
`vitepress-plugin-mermaid` + `vitepress-mermaid-renderer`; the parse gate
(`mermaid:lint`) also runs in `scripts/check-parallel.mjs` and in the
GitHub Pages deploy workflow.

### GitHub Pages

`.github/workflows/deploy.yml` deploys the built site to GitHub Pages on
every push to `dev` (and via `workflow_dispatch`): install deps →
`mermaid:lint` → `docs:build` → `actions/deploy-pages@v4`. Requires the
repo setting **Settings → Pages → Source: GitHub Actions** (first deploy
fails until that toggle is flipped).

### App-served docs (optional, separate)

- `/docs/*` routes can also be served by the application itself from the
  prebuilt `docs/.vitepress/dist/` directory
- Disabled with `DOCS_ENABLED=false`
- Sections can be individually hidden via config (e.g., hide internal
  architecture docs from public)

## Docker Compose (Production Template)

Canonical file: `deploy/docker-compose.yml` (Caddy + app; SQLite on the
`app_data` volume — no Postgres service, the runtime ignores `db.type`/`db.url`).
Start with:

```bash
DOMAIN=lore.example.com ACME_EMAIL=admin@example.com \
  docker compose -f deploy/docker-compose.yml up -d
```


### Supervised restart (first-boot contention)

Exit-code contract (`src/server/index.ts`): `75` means the boot lost the
first-boot promotion race — the winner's `config.local.yaml` is on disk, so
re-running adopts it; `0` is clean shutdown; `1` is crash.

- **systemd:** `ExecStart` points at the shipped `scripts/run-app.sh`
  wrapper, which `exec`s the app (signals and exit codes propagate
  unchanged). `Restart=on-failure` restarts `75` and `1`; install steps are
  in `docs/ops/bare-metal-deploy.md` §7.
- **compose:** services run `restart: unless-stopped`
  (`deploy/docker-compose.yml`) — every exit restarts the container;
  `docker compose stop` is the clean stop.
- **manual:** re-run until the exit is not `75`:

```sh
scripts/run-app.sh "$@"
until [ $? -ne 75 ]; do scripts/run-app.sh "$@"; done
```

### Supervision on compose

All three services run `restart: unless-stopped`: any exit code — including `75` (first-boot contention retry) and `1` (crash) — restarts the container, and `0` does too (the policy is exit-code-blind; `docker compose stop`/`down` is the clean stop). Ordering comes from `depends_on` (`app` waits for `db` `service_healthy`); the service `healthcheck` polls `/api/health` (liveness). Readiness of the app itself is the `/health/ready` gate — the contract supervisors gate on. The full hierarchy (outer owns the app, app owns its in-process children, app never owns siblings), the per-launcher exit-code table, and the rejected alternatives (no standalone watchdog, no `SIGHUP`-as-reload, no app-level sibling supervision, no watcher on `config.local.yaml`) are declared once in `docs/ops/bare-metal-deploy.md` (§§5.5.1/7.2.1) and not duplicated here.

## Platform Support

See [`platform-support.md`](./platform-support.md) for Windows, Android (Termux), and cross-platform compatibility notes.

## Related Specs

- [`docs/spec/deployment.md`](./deployment.md) — ACID guarantees by backend, write-path notes, backend selection guidance
