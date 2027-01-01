<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Implementation Details

## Technology Stack

### Backend

- **Runtime**: [Bun](https://bun.sh) — Fast TypeScript/JavaScript runtime, runs
  `.ts` directly
- **Language**: TypeScript 5.4+ strict mode
- **Database**:
  - Primary: SQLite (via `bun:sqlite` — native, no extra deps) for local
    development
  - Query Builder: [Kysely](https://kysely.dev/) with `BunSqliteDialect` —
    type-safe queries
  - PostgreSQL is a future dialect-swap target; only SQLite is wired today
- **Server**: Elysia app on Bun's native HTTP server (`BunAdapter`); route
  modules register on Elysia and unmigrated routes fall through to
  `handleApiRequest` (`src/elysia-app.ts`)
- **Middleware**: Elysia request hooks + composable middleware in
  `src/middleware/` (auth, CSRF, request-id, lifecycle, rate limits); no
  Express/Koa dependency
- **Validation**: Elysia's TypeBox-based `t` schemas in `src/validation/schemas/` (per-domain TypeBox files) — schema-per-route group with shared field fragments, logger integration. (A Zod migration is aspirational — see `docs/meta/code-practices-improvements/06-schemas-and-openapi.md`.)

### Frontend

- **Web UI**: htmx (server-driven AJAX) + Alpine.js (client-side interactivity)
- **TUI Mode**: `@oh-my-pi/pi-tui` — terminal UI library, pinned exact and
  imported through package subpaths only (`src/tui/pi.ts` is the sole module
  allowed to name the package)
- **Documentation**: VitePress SSG for rich docs, optional; plain Markdown
  default

### Tooling

- **Package Manager**: Bun's built-in package manager
- **Type Checking**: `tsgo --noEmit` against the repo tsconfigs (`typecheck:backend`, `typecheck:frontend`, `typecheck:scripts`)
- **Linting**: ESLint 9 (flat config) with `typescript-eslint`
  strictTypeChecked, `unicorn`, `sonarjs`; `oxlint` also configured
- **Formatting**: `dprint` (`bun run format`)
- **Markdown**: `markdownlint-cli2` for docs quality

## Core Implementation Details

### Middleware Pipeline

Located in `src/middleware/`

#### Architecture

Requests enter through the Elysia app (`src/elysia-app.ts`) on Bun's native
HTTP server. Elysia hooks and middleware under `src/middleware/` handle auth,
CSRF, request IDs, lifecycle events, rate limits, and validation; routes not
yet registered on Elysia fall through to the catch-all `handleApiRequest`
dispatcher. No Express/Koa dependency.

Middleware processes each request through these stages:

1. **Auth middleware** — Extracts Bearer token, SHA-256 hashes it, looks up
   session in DB. If invalid → returns `401 Unauthorized`. On success →
   populates `RequestContext`
2. **Role guard** — Checks route permissions against `context.userRole`. If role
   lacks access → returns `403 Forbidden`
3. **Route dispatch** — Delegates to domain controller. Controller calls service
   → service calls DB. Returns `Response`
4. **Error boundary** — Catches exceptions from any middleware or handler →
   returns structured error envelope

#### RequestContext

Shared context object passed through the pipeline, populated by auth middleware
and consumed by route handlers:

```
RequestContext { userId, userRole, sessionId }
```

#### Auth Middleware (`src/middleware/auth/`)

JWT (primary) + legacy opaque session token model:

- JWT (new logins): signed with `authConfig.jwtSecret`, verified per request
  via `verifyJwt()`; `sub` → userId, `sid` → sessionId.
- Legacy opaque token (older sessions): SHA-256 hash in `sessions.secret_hash`,
  resolved via `resolveUserIdFromRequest()` in `src/middleware/auth/token.ts`.
- Solo mode (`authConfig.required === false`): bypasses token check; returns a
  singleton solo user context; no DB lookup per request.


`src/middleware/` exports focused middleware functions applied by the Elysia
app and handler pipeline; errors bubble to the error boundary.

#### Priority

1. **Auth** — session extraction, user identity
2. **Access control** — role gates on admin routes (see
   `./users-sessions.md`)
3. **Validation** — incremental, per-route schema checks (phased implementation)

Rate limiting is layered: in-app limiters (`src/middleware/rate-limit.ts`)
cover login/guest traffic, and reverse-proxy limits are recommended for
production.

### Runtime Validation Layer

> Note: a `src/schemas/` Zod layer does not exist. The implemented stack is
> Elysia `t` (TypeBox) schemas centralized in `src/validation/schemas/`
> (per-domain files). The design below describes the **current** TypeBox
> approach; the Zod/OpenAPI migration is aspirational only
> (see `docs/meta/code-practices-improvements/06-schemas-and-openapi.md`).

Request/response validation lives in `src/validation/schemas/` using Elysia's
TypeBox `t` schemas. Each route group defines its request/response schemas there.

#### Design

- **Single source of truth**: Schema = TypeScript type + runtime validation +
  OpenAPI documentation. Use `t.Static<typeof schema>` for inferred types.
- **Composition**: Shared field fragments in `src/validation/schemas/`
  eliminate per-field duplication across schemas — e.g. `uidField`,
  `displayNameField`, `optionalDescription`, `paginationQuery`.
- **Enum sharing**: Route schemas import enum definitions from `src/db/enums.ts`
  (already single source of truth) — no enum duplication.
- **DB separation**: Kysely table types (`src/db/schema-*.ts`) remain unchanged
  — they describe DB rows. Validation schemas describe API contracts. Field
  overlap (~40%) is inherent: the API contract is a different boundary than the
  DB schema.
- **Logger integration**: Validation failures log at debug level via
  `getLogger().child({ module: "validation", requestId, userId })` — detailed
  issues in dev, silent in prod (error code returned to client).
- **No rewrite**: Existing route handlers, factories, seed data, and Kysely
  types are unaffected. The TypeBox schema validates the parsed body and
  provides typed `.data`.

### Database Layer

Located in `src/db/`

#### Database Approach

[Bun ships `bun:sqlite`](https://bun.sh/docs/api/sqlite) natively — fast, zero
deps. [Kysely](https://kysely.dev/) provides type-safe query building on top.

1. **SQLite (default):** Kysely with `BunSqliteDialect`:

   ts
   interface SyntheticTestCaseResult {
   scenarioId: string; // parent SyntheticData row
   caseId: string;
   scenarioType: SyntheticDataType;
   mode: SyntheticTestMode;
   status: "passed" | "failed" | "skipped";
   expected: Record<string, unknown>;
   actual: Record<string, unknown>;
   reason?: string;
   }

interface SyntheticTestRunResult {
runId: string;
mode: SyntheticTestMode;
total: number;
passed: number;
failed: number;
skipped: number;
results: SyntheticTestCaseResult[];
summary: { passRate: number; suggestedThresholds?: { accept; regenerate; escalate } };
startedAt: string;
finishedAt: string;
}

````
When `autoValidate` is set and a `synthetic_data` row passes every case in
`replay`/`regression`, the runner transitions it to `validated` via
`syntheticDataStatusMachine` (no free mutation).

**Routes:** not wired — `POST /api/synthetic/test/run` (and a results
endpoint) are pending, per the "no wiring yet" directive. The request shape
`SyntheticTestRunRequest` already exists in `story-api-types.ts`.

#### Implemented State

**Implemented (no route wiring yet — by design):**

- Turn orchestration — `src/turning/` `TurnManager` (5 strategies, regeneration, pause/resume, `chats.story_state` persistence)
- GM execution — `GameMasterService` (LLM/Human/Hybrid, decisions, override, narration inject)
- Quality evaluation — `QualityEvaluator` (heuristic multi-dimension scoring)
- World state — `WorldStateService` (snapshots, NPC/location dynamics, context feed)
- Items — `ItemsService`
- Quests — `QuestEngine` (lifecycle + progress + rewards)
- World-event pipeline — `events/` extract → validate → apply
- Synthetic generation — `SyntheticGenerator` (Phase 6) with `syntheticDataStatusMachine`
  (generated → validated → approved/rejected → archived); covered by
  `synthetic/generator.test.ts` (5 tests)
- Synthetic test _runner_ — `SyntheticTestRunner` executes `SyntheticData` scenarios
  in 5 modes (replay / mutation / regression / calibration / stress) against the
  pipeline; read-only (quest/escalation evaluated against live DB state without
  mutating it). LLM-backed paths (TurnManager orchestration, GM decisions) are
  optional; when absent the runner falls back to structural/heuristic checks and
  marks cases `skipped`.

**Pending:**

- Story + synthetic REST surface — `/api/story/*` and `/api/synthetic/*`
  controllers/routes are not implemented (deferred per "no wiring yet").

**Schema:** `locations`, `story_turns`, `quests`, `quest_progress`, `world_states`,
`npc_states`, `location_states`, `synthetic_data` (see [`docs/schema.md`](./schema.md)).
Note: there is **no** `world_events` table — world events live inside
`world_states.snapshot` (JSON); `WorldStateTransition` synthetic cases derive from
snapshot diffs.

#### Turn Strategies

| Strategy       | Description                                        | Method                |
| -------------- | -------------------------------------------------- | --------------------- |
| `round_robin`  | Fixed order: Actor A → B → C → A...                | `roundRobinSelect()`  |
| `scene_based`  | Narrator every 3rd turn, otherwise round-robin     | `sceneBasedSelect()`  |
| `initiative`   | Random shuffle per turn (initiative roll)          | `initiativeSelect()`  |
| `quest_driven` | Prioritize actors relevant to active quests        | `questDrivenSelect()` |
| `hybrid`       | Quest-driven every 5th turn, scene-based otherwise | `hybridSelect()`      |

#### Turn Manager State

The `TurnManager` serializes its state to `chats.story_state` (JSON) for crash
resilience. State includes: current turn number, current actor, turn order,
strategy, pause flag, pending regeneration info.

### Assistant

Located in `src/assistant/`

#### Service Layer (`src/assistant/service.ts`)

- Rule-based MVP: keyword detection → predefined responses with confidence
  scores
- Response shape: `{ type, content, confidence }`
- Designed to be swapped for LLM-backed agent runtime later
- See [`docs/use-case-agentic-workspace.md`](./use-case-agentic-workspace.md)
  for the planned evolution into an **Agent Runtime**

#### **Note:** No dedicated `src/assistant/controller.ts` or `POST /api/assistant` endpoint exists.

<!-- GAP: assistant standalone API endpoint is aspirational (post-MVP). The assistant
     is invoked internally by `src/routes/messages/` during generation. -->

### Content Module

Located in `src/content/`

Utilities for content encoding, decoding, minification, and asset compression:

| File          | Purpose                                                          |
| ------------- | ---------------------------------------------------------------- |
| `encode.ts`   | `encodeContent()` — encode message content (gzip/zstd/brotli)    |
| `decode.ts`   | `decodeContent()` — decode message content                       |
| `minify.ts`   | `minifyText()` — strip whitespace/newlines for compact storage   |
| `compress.ts` | `compressAssets()` — batch compression of uploaded assets        |
| `types.ts`    | Shared types: `ContentEncoding`, `EncodeResult`, `DecodeOptions` |

### Age Gate Module

Located in `src/age-gate/`

Provides user age verification for NSFW content compliance:

| File              | Purpose                                                                      |
| ----------------- | ---------------------------------------------------------------------------- |
| `service.ts`      | `AgeGateService` — validates birth dates, calculates age, checks minimum age |
| `controller.ts`   | Route handler — accepts birth date, validates, returns status                |
| `service.test.ts` | Unit tests for age calculation and minimum age enforcement                   |

- Configurable: `ageGate.enabled`, `ageGate.minimumAge`, `ageGate.mode`
- Modes: `none`, `self-declaration`, `verification` (reserved)

### Plugin System

Located in `src/plugins/` (loader, registry, tool policy, config store) and
`packages/plugins/` (core and community plugins).

See [`plugin-system.md`](./plugin-system.md) for the full specification.
See also [`docs/use-case-agentic-workspace.md`](./use-case-agentic-workspace.md)
for the plugin architecture design in the agentic context.

Plugin types:

- **Core plugins**: bundled with loop-lore — shipped under `packages/plugins/core/`
  (dice roller, card battle, RPS, RenPy export, image editing, MCP bridge, …)
- **Community plugins**: third-party — shipped examples under
  `packages/plugins/community/`; disabled until an admin approves them
- **Local plugins**: user-created, dropped in `plugins/local/`

The Plugin interface exposes lifecycle hooks (`onLoad`, `onUnload`) and
extension points: tools, agent roles, API routes, UI components, event handlers,
migrations.

### Memory System

See [`memory-system.md`](./memory-system.md) for the three-tier memory
architecture:

- **Episodic**: Chronological conversation records → stored as messages
- **Semantic**: Extracted facts, concepts, relationships → stored as assets
- **Procedural**: Learned patterns, skills, strategies → stored in actor
  settings

### TUI Mode

Located in `src/tui/` — built on `@oh-my-pi/pi-tui` (pinned exact; subpath
imports only via `src/tui/pi.ts`). Detailed in
[`docs/spec/terminal-ui.md`](./terminal-ui.md).

#### Main Application (`src/tui/app.ts`)

- Creates a pi-tui `TUI` over `ProcessTerminal` with an `AppShell` root
  component (chat column, optional asset sidebar, status bar)
- Initializes and manages child components (chat widget, asset view, overlays)
- Handles global keyboard shortcuts through one pi-tui input listener
- Coordinates data flow between components

#### Chat, asset, and overlay surfaces

- Chat widget (`src/tui/chat/`): scrollable message history, `setChatId()`, slash-command completion strip
- Asset view (`src/tui/asset-view.ts`): sidebar showing the current chat's linked assets
- Overlays: chat picker (F1), harness runs (F3), models (F6) — `src/tui/chat-picker.ts`, `src/tui/harness/`, `src/tui/models-overlay.ts`
- See `docs/spec/terminal-ui.md` for the per-surface inventory

### API Integration

- TUI communicates with backend API using relative URLs (same origin)
- Uses `fetch` API for HTTP requests
- Error handling displays messages in chat view

## Configuration

Config loaded from project root: `config.yaml`, `config.yml`, or `config.toml`.
Falls back to defaults if no file found.

### Config Schema

See `src/config/schema/` for the full `Config` interface with TypeScript
types.

```yaml
server:
  port: 3000
  host: "localhost"
  tls:
    key: "./data/certs/key.pem" # auto-generated if missing
    cert: "./data/certs/cert.pem" # auto-generated if missing

db:
  type: sqlite # only SQLite is wired; postgres is a future dialect target
  sqliteFilename: "../loop-lore-data/loop-lore.db"

assets:
  enabled: true
  uploadDir: "../loop-lore-data/uploads"
  maxFileSize: 10485760 # 10 MB
  compression: true

assistant:
  enabled: true

logging:
  level: debug # "debug", "info", "warn", "error"

tui:
  enabled: true

docs:
  enabled: true
  # public: ["guide", "frontend"]    # restrict to user-facing sections

ageGate:
  enabled: false
  minimumAge: 18
  mode: self-declaration # "none", "self-declaration", "verification"

auth:
  required: false # true = remote multi-user, false = demo/solo
  guestAccess: false # true = visitors without an account get a read-mostly guest context
  registrationOpen: true # allow new user registration
  sessionTimeoutHours: 24 # idle session timeout
  maxSessionsPerUser: 10 # max simultaneous sessions per user
````

### Environment Variable Override

Env vars override config file values (12-factor style). Mapping in
`src/config/load/`:

| Env Var                  | Config Path                | Type    |
| ------------------------ | -------------------------- | ------- |
| `PORT`                   | `server.port`              | number  |
| `HOST`                   | `server.host`              | string  |
| `DB_TYPE`                | `db.type`                  | string  |
| `SQLITE_FILENAME`        | `db.sqliteFilename`        | string  |
| `DATABASE_URL`           | `db.url`                   | string  |
| `ENABLE_ASSETS`          | `assets.enabled`           | boolean |
| `ASSETS_UPLOAD_DIR`      | `assets.uploadDir`         | string  |
| `ASSETS_MAX_FILE_SIZE`   | `assets.maxFileSize`       | number  |
| `ASSETS_COMPRESSION`     | `assets.compression`       | boolean |
| `ENABLE_ASSISTANT`       | `assistant.enabled`        | boolean |
| `LOG_LEVEL`              | `logging.level`            | string  |
| `ENABLE_TUI`             | `tui.enabled`              | boolean |
| `WEB_EDITOR`              | `web.editor`               | string  |
| `WEB_TERMINAL_ENABLED`    | `web.terminal.enabled`     | boolean |
| `ENABLE_DOCS`            | `docs.enabled`             | boolean |
| `TLS_KEY`                | `server.tls.key`           | string  |
| `TLS_CERT`               | `server.tls.cert`          | string  |
| `AUTH_REQUIRED`          | `auth.required`            | boolean |
| `AUTH_GUEST_ACCESS`      | `auth.guestAccess`         | boolean |
| `AUTH_REGISTRATION_OPEN` | `auth.registrationOpen`    | boolean |
| `SESSION_TIMEOUT_HOURS`  | `auth.sessionTimeoutHours` | number  |
| `SESSION_MAX_PER_USER`   | `auth.maxSessionsPerUser`  | number  |

## Development Setup

### Prerequisites

- [Bun](https://bun.sh) (v1.0+)
- Git

### Installation

### Available Scripts

| Command                 | Purpose                                                          |
| ----------------------- | ---------------------------------------------------------------- |
| `bun run dev`           | Build frontend bundles, then dev server with `--watch`           |
| `bun run start`         | Production server                                                |
| `bun run tui`           | Start TUI interface                                              |
| `bun run build`         | Build frontend + server bundle + native/egui (optional)          |
| `bun run db:migrate`    | Run database migrations                                          |
| `bun run check`         | Parallel check gate suite                                        |
| `bun run lint`          | Run ESLint                                                       |
| `bun run format`        | Check formatting with dprint                                     |
| `bun run format:fix`    | Auto-format with dprint                                          |
| `bun run typecheck`     | `tsgo --noEmit` (backend)                                        |
| `bun run test`          | Run tests (bun test)                                             |
| `bun run test:coverage` | Run tests with coverage                                          |
| `bun run md:lint`       | Lint markdown files                                              |
| `bun run md:lint:fix`   | Auto-fix markdown issues                                         |
| `bun run docs:dev`      | Start VitePress dev server for docs                              |
| `bun run docs:build`    | Build VitePress docs                                             |

## Production Deployment

### Disabling Documentation in Production

1. Set environment variable: `DOCS_ENABLED=false`
2. Or set in config: `{ docs: { enabled: false } }`

### Environment-specific Configuration

- Create `.env.production` for production-specific variables
- Use `NODE_ENV=production` to enable production optimizations
- Consider using a process manager like PM2 or systemd

### Reverse Proxy Setup

Recommended to put behind a reverse proxy (NGINX, Caddy, etc.) for:

- SSL termination
- Load balancing
- Static file serving (if serving web UI)
- Rate limiting (in-app limiters cover login/guest traffic; add reverse-proxy
  limits for production)

## Testing Strategy

### Unit Tests

- Test individual services (assistant, generation, database adapters)
- Mock external dependencies (database, APIs)
- Framework: Bun's built-in test runner (`bun test` — Jest-compatible API)

### Integration Tests

- Test API endpoints using `fetch` with full server lifecycle
- Test database migrations and rollbacks
- Test service interactions

### End-to-End Tests

- Manual testing checklist for features
- Synthetic data from story sessions can generate regression test scenarios

## Build Artifacts

- `scripts/build-frontend.mjs` bundles JS and copies/compresses HTML and static
  assets into `dist/public/` (run by `bun run dev` and `bun run build`)
- Pre-compressed (gzip/brotli) variants served when available
- Bun handles `If-None-Match` / `If-Modified-Since` for caching
- See [`build-deploy.md`](./build-deploy.md) for full deployment guide
- See [`architecture.md`](./architecture.md) for system architecture
  overview

## License

This project is licensed under the LGPL-3.0-or-later License (core code).\
Documentation is MIT. Plugins may use Apache-2.0 OR MIT.\
See [LICENSE](../../LICENSE) and [LICENSES/](../../LICENSES/) for full texts.
