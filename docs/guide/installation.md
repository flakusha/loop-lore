<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Installation

## Prerequisites

- [Bun](https://bun.sh) v1.0+
- Git
- SQLite3 (local dev)

## Quick Start

### macOS / Linux

Server at `http://localhost:3000`

```bash
git clone <repository-url>
cd loop-lore
bun install
bun run db:migrate
bun run dev
```

### Windows

TUI requires Windows Terminal or WSL. PowerShell/CMD unsupported.

```powershell
git clone <repository-url>
cd loop-lore
bun install
bun run db:migrate
bun run dev
```

**Windows launchers:** `scripts/start.bat` (double-click) and `scripts/start.ps1`
(`.\scripts\start.ps1`, add `-Tui` for the TUI) set `NODE_ENV`, run
`bun install` if `node_modules` is missing, and start the server. They print a
hint when the configured port is already in use.

**Windows considerations:** OpenSSL needed for TLS cert auto-gen. Binary paths (`llama-server.exe`, `sd-server.exe`) must be in system PATH for auto-start features.

## Scripts

| Command                | Description                        |
| ---------------------- | ---------------------------------- |
| `bun run dev`          | Start dev server (hot reload)      |
| `bun run start`        | Start production server            |
| `bun run tui`          | Start TUI interface                |
| `bun run build`        | Build static assets for production |
| `bun run db:migrate`   | Run pending migrations             |
| `bun run init`         | Promote first-boot config without starting the server |
| `bun run vendor:sync`  | Converge pinned vendor sources in `vendor/` |
| `bun run lint`         | Run ESLint                         |
| `bun run format`       | Check formatting with dprint (`format:fix` to write) |
| `bun run docs:dev`     | Start documentation dev server     |
| `bun run docs:build`   | Build documentation for production |
| `bun run docs:preview` | Preview built documentation        |
| `bun run mermaid:lint` | Validate mermaid diagram blocks in docs |

## Environment

Create `.env` in root:

```
DB_TYPE=sqlite
PORT=3000
HOST=localhost
ENABLE_TUI=true
ENABLE_ASSISTANT=true
DOCS_ENABLED=true
```

Runtime state (SQLite database, uploads, TLS certs) lives outside the repo, under
the XDG state dir — one directory per instance. The database path is chosen by
environment variables, not config keys — put them in `.env` (or the shell):

- `LOOP_LORE_DB_PATH` — absolute path of the SQLite file; wins over the per-instance default.
- `LOOP_LORE_STATE_DIR` — the state root; wins over `$XDG_STATE_HOME/loop-lore`.
- `XDG_STATE_HOME` — XDG base directory; `loop-lore` is appended to it.

`config.db.sqliteFilename` is ignored at runtime: the server resolves the database
path from `LOOP_LORE_DB_PATH` or the per-instance state dir. See
[state and instances](./state-and-instances.md).

## Docker

Container image at repo-root `Dockerfile` (multi-stage); full stack (Caddy TLS + app + Postgres) in `deploy/docker-compose.yml`. See [`spec/build-deploy.md`](../spec/build-deploy.md).

```bash
docker build -t loop-lore:latest .
```

## First boot

A fresh clone with no env vars boots directly: when `NODE_ENV` is unset
(prod-like) and no config file exists, the server generates PII secrets
(`nsfw.piiSecret`, `nsfw.reporterHashSecret`,
`observability.telemetry.piiSecret`) into gitignored `config.local.yaml`
(chmod 0600) instead of failing. Deleting that file restores fresh-clone
behavior. Remaining setup (providers, encryption, model roles, TLS) is
reported machine-readably at `GET /api/v1/setup/state` (admin-gated).

Chat readiness (the `provider.health` and `model.roles` checks) requires a
catalog entry of kind `llm`: a honkbox instance whose `/v1/models` catalog
only lists non-LLM kinds (sd, vae, lora, …) passes raw connectivity but
fails these checks with a "no LLM-capable entry (kind llm)" hint.

Without booting the server, `bun run init` runs the same promotion writer and
prints the path of the generated `config.local.yaml`. Like first boot, it
refuses when any config file already exists; `bun run init -- --force` overwrites
only the promoted `config.local.yaml` (other config files are never touched).
`bun run doctor` prints the same setup-state report as `GET /api/v1/setup/state`
without a running server (`--json` for machine-readable output; exit 1 when any
check fails). It opens — and on a fresh clone creates — the instance SQLite
database via the server's lazy `getDatabase()` (the checks read in-process
state; the database handle is only passed through for model-role overrides),
and no migrations are run.

### Vendor sources

`bun run vendor:sync` is an opt-in source-tree sync from the pinned revisions in
`vendor.manifest.toml`. It converges the gitignored `vendor/` scratch checkout;
nothing under `vendor/` is committed. `bun run vendor:sync -- --dry-run`
reports what would change without network access. A dirty checkout — a
different revision or local edits — is refused, never discarded: keep your work,
then follow the printed reset hint and sync again to move to a new pin.

`bun run init -- --with-vendor` chains the same sync after config promotion
succeeds. A sync failure is reported after the promotion outcome, so a
successful promotion is never reported as a failed one.

Reset hints are platform-specific (`rm -rf` on POSIX, `Remove-Item -Recurse -Force` on Windows); vendored trees are local source checkouts, so Windows users build companion binaries themselves.

## Verification

1. Web UI at `http://localhost:3000`
2. TUI via `bun run tui` in separate terminal
3. Docs at `http://localhost:3000/docs/`
4. API endpoints responding
