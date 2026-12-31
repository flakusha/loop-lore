<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Application Architecture

## Overview

loop-lore is a lightweight LLM RPG chat platform with modern tooling (SillyTavern-inspired, but architecturally distinct). The architecture prioritizes minimal local setup, easy distributed deployment, and data integrity.

## Guiding Principles

## System Layers

A request traverses four layers top-to-bottom:

**1. Client Layer** — Entry points for user interaction:

- Web UI (htmx + Alpine.js) — browser-based, AJAX partial updates
- TUI (@oh-my-pi/pi-tui) — terminal interface for power users
- API (REST) — programmatic access via curl, scripts, integrations

**2. Server Layer** — Bun HTTP server receives client traffic:

- Serves static assets (HTML, CSS, JS) with pre-compressed variants
- Middleware pipeline processes every request in order: auth extraction → role guard → route dispatch
- Route handlers delegate to domain services

**3. Service Layer** — Domain logic isolated per concern:

- Assistant, Assets, Chat, Generation, Story, Content, Age Gate, Dice, Character, User/Session
- Each service depends on the DB adapter interface, never concrete implementations

**4. Data Layer** — Abstracted storage backend:

- Default: SQLite via `bun:sqlite` (zero-config, local solo use)
- PostgreSQL is a future dialect-swap target; only SQLite is wired (`createSqliteDialect`)

### Client Layer

- **Web**: htmx for AJAX partial updates, Alpine.js for client state/interactivity. HTML prebuilt and pre-compressed where possible.
- **TUI**: `@oh-my-pi/pi-tui` terminal interface for power users.
- **API**: REST endpoints consumed by any client (web, TUI, curl, scripts).

### Server Layer

Elysia (`src/elysia-app.ts`) runs on Bun's native HTTP server (`BunAdapter`) and handles routing, static file serving, session management, and request lifecycle; route modules register on Elysia, and unmigrated routes fall through to the catch-all `handleApiRequest` dispatcher. No Express/Koa dependency.

Request lifecycle flows through a middleware pipeline before reaching route handlers:

1. **Auth middleware** — extracts Bearer token from `Authorization` header, hashes it, looks up session in DB, populates `RequestContext { userId, userRole, sessionId }`
2. **Role guard** — checks route permissions against user role (admin routes need admin role)
3. **Route dispatch** — delegates to domain controllers (age-gate, generation, etc.)

Middleware is defined in `src/middleware/` — see [`docs/implementation.md`](./implementation.md#middleware-pipeline).

### Service Layer

Domain logic isolated in service modules. Each service depends only on the DB adapter interface, not concrete implementations.

### Data Layer

Abstracted through `DatabaseAdapter` interface. Default: SQLite (zero-config, local solo use). Postgres is only a `DbType` enum value with no dialect wiring (SQLite only). SQLite is rejected for multi-instance deployments — see `src/config/load/` `validateDatabaseSafety()` for enforcement. Source of truth: `src/config/sections/database.ts`.

## Request Flow (Web)

Seven-step journey for a typical web interaction:

## Static Asset Serving

- `scripts/build-frontend.mjs` bundles JS, copies/compresses HTML and static
  assets into `dist/public/` (run by `bun run dev` and `bun run build`)
- Pre-compressed (gzip/brotli) variants served when available
- Bun handles `If-None-Match` / `If-Modified-Since` for caching
- Source templates live in `src/views/`; static source in `src/public/`

## Documentation Serving

- `/docs/*` routes serve prebuilt HTML from `docs/.vitepress/dist/`
- Controlled by `docs` config block:
  - `docs.enabled: false` → all docs routes return 404
  - `docs.public: [list]` → allowlist of visible section prefixes. Example: `["guide", "frontend", "assets"]` restricts docs to user-facing content only. Empty or absent = all sections visible
- Docs are a VitePress site (`bun run docs:build` → `docs/.vitepress/dist/`); deployed to GitHub Pages via `.github/workflows/deploy.yml`

## Multi-Process/Session Architecture

- Single Bun process handles all clients in local/solo mode
- For multi-user: reverse proxy (nginx/caddy) + multiple Bun workers or container instances
- Session state stored in DB (not in-memory) for crash resilience
- WebSocket upgrades handled by `Bun.serve` (terminal PTY + room signaling)
