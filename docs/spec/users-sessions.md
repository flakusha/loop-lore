<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Users, Roles & Sessions

## Overview

loop-lore supports two session models:

1. **Remote multi-user** — authenticated users with roles, simultaneous sessions
2. **Local demo/solo** — single-user mode, no auth required, HTTP or HTTPS

Both models share the same underlying session storage and message handling. The difference is the authentication layer.

## User Model

Full table definition in `src/db/schema-core.ts` → `Users` interface.

**Key fields:**

- `id` — UUID (primary key)
- `username` — string (unique)
- `display_name` — string
- `secret_hash` — string (nullable for demo users, hashed with scrypt)
- `role` — `UserRole` (see `src/db/enums-core/users.ts`; expanded beyond the four MVP roles)
- `settings` — JSON (preferences, UI config)
- `birth_date` — string (nullable, ISO date — age gate)
- `age_gate_accepted_at` — string (nullable, ISO timestamp — age gate)
- `created_at` — timestamp
- `last_seen_at` — timestamp

Password hashing: **scrypt** (native Bun `Bun.password.hash`). No bcrypt/argon2 deps for MVP.

### Roles

| Role     | Permissions                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`  | Full access. Manage users, system config, view all messages/stats.                                                                          |
| `user`   | Standard. Create/manage own chats, characters, assets. View own message stats.                                                              |
| `viewer` | Read-only. View assigned chats, no editing.                                                                                                 |
| `solo`   | Implicit role for local demo mode. Instance owner — admin-equivalent (user mgmt, system + age-gate config) within the single-user instance. |
| others   | Additional roles per `UserRole` (`moderator`, `creator`, `player`, `guest`, `bot`, `tester`, `custom`) — permissions follow the nearest MVP role unless routes state otherwise. |

### Role-Based Feature Access

| Feature                                  | admin | user   | viewer | solo |
| ---------------------------------------- | ----- | ------ | ------ | ---- |
| Create chats                             | ✓     | ✓      |        | ✓    |
| Edit messages                            | ✓     | own    |        | ✓    |
| Delete messages                          | ✓     | own    |        | ✓    |
| Hide messages (soft-delete)              | ✓     | own    |        | ✓    |
| View message stats (tokens, cost, speed) | all   | own    |        | ✓    |
| Manage users                             | ✓     |        |        | ✓    |
| System config                            | ✓     |        |        | ✓    |
| Configure age gate                       | ✓     |        |        | ✓    |
| View docs (hidden sections)              | all   | public | public | all  |

## Session Model

Full table definition in `src/db/schema-core.ts` → `Sessions` interface.

### Remote Multi-User Sessions

- Session token stored in DB (not in-memory) — survives server restart
- Token: **JWT (primary)** signed with `authConfig.jwtSecret` (HMAC, see
  `src/auth/jwt.ts`). JWT payload `{ sub: userId, sid: sessionId }` is verified
  per request via `verifyJwt()`. New logins emit JWTs.
- **Legacy fallback**: opaque UUID v4 token, SHA-256 hashed and stored in
  `sessions.secret_hash` (legacy `resolveUserIdFromRequest()` path in
  `src/middleware/auth/token.ts`). Used only for older sessions created before
  the JWT migration.
- Multiple simultaneous sessions per user allowed (configurable max,
  `auth.maxSessionsPerUser`)
- Session timeout configurable (`auth.sessionTimeoutHours`, default: 24h idle;
  must stay coherent with `auth.jwtExpiresIn` — a divergence warning fires on
  boot, see `src/config/load/safety.ts`)
- Web clients carry the token in the `ll_token` HttpOnly cookie; API clients may
  use `Authorization: Bearer [REDACTED:Authorization header]

### Session Management API + Settings Panel

- `GET /api/v1/sessions` — list the caller's sessions (admin sees all), rows
  sanitized via `sanitizeSession` (`src/routes/sessions.ts`):
  `{ id, userId, ip, userAgent, createdAt, lastActivity, expiresAt, isCurrent }`
- `GET /api/v1/sessions/:id` — session detail (admin or self)
- `DELETE /api/v1/sessions/:id` — remote force-logout (admin or self;
  deleting the current session is rejected with 400 — use
  `/api/auth/logout` instead)
- `POST /api/v1/sessions/:id/switch` — switch the active login to another
  device session: verifies ownership + expiry, rotates the session cookie
  (`src/routes/sessions-switch.ts`); an expired target answers 410 and the
  row is removed
- Settings → **Sessions** tab (partial
  `src/components/security/sessions-panel.html`, Alpine component
  `sessionsPanel()` in `src/frontend/alpine/settings-sessions.ts`): lists
  device rows with the current-session badge and wires revoke/switch

### Rate Limiting

Applied per-IP to auth endpoints:

| Endpoint                  | Rate Limit      |
| ------------------------- | --------------- |
| `POST /api/auth/login`    | 10 requests/min |
| `POST /api/auth/register` | 3 requests/hr   |

Rate limit headers returned: `X-RateLimit-Remaining`, `X-RateLimit-Reset`.
On violation: `429 Too Many Requests` with `ErrorCode.TOO_MANY_REQUESTS`.

### Local Demo / Solo Sessions

- No authentication required — `auth.required = false` (allowed only in `bun dev` run mode with `AUTH_REQUIRED` unset)
- Single implicit user (role: `solo`)
- Session created on first request, persisted in DB
- Works over HTTP or HTTPS (cert config optional)
- Auto-creates demo data on first run (sample character, welcome chat)
- **No permission checks** — solo user has full access within own session
- **Demo → Live switch not supported** — changing `auth.required` mid-session breaks DX

## HTTPS Support

- Local HTTPS via self-signed cert (auto-generated on first run via OpenSSL; when the certs cannot be provisioned the server fails closed instead of serving plaintext)
- Remote HTTPS via reverse proxy (recommended) or bun's TLS options
- Config: `TLS_KEY` / `SERVER_TLS_KEY`, `TLS_CERT` / `SERVER_TLS_CERT` env vars or `server.tls.key`/`server.tls.cert` in config file
- Auto-generation runs when cert files are missing and OpenSSL is available
- HTTPS port: explicit `server.httpsPort` / `SERVER_HTTPS_PORT` (default `0` = random port when TLS is configured; never derived from the HTTP port)

## Multi-User Setup (Distributed)

### Option 1: Single process + SQLite (light multi-user)

- One Bun process handles all users
- SQLite with WAL mode for concurrent reads
- Suitable for small groups (5-20 users)

### Option 2: Single process + Postgres (medium scale — planned)

- Same architecture, swap adapter to Postgres (not wired yet: `DbType`
  enum value only)
- Better concurrent write performance

### Option 3: Containerized + reverse proxy (production — planned)

- Each Bun instance behind nginx/caddy
- Postgres backend (planned; no dialect wired yet)
- Redis for session cache (optional)
- Horizontal scale via additional Bun workers

## Configuration

Config keys defined in `src/config/schema/` → `AuthConfig`.

Env overrides:

```shell
AUTH_REQUIRED=true                  # true=multi-user; false=demo/solo (dev run mode only)
AUTH_GUEST_ACCESS=false             # true=visitors without an account get a read-mostly guest context
AUTH_REGISTRATION_OPEN=true         # allow /api/auth/register (must be enforced)
SESSION_TIMEOUT_HOURS=24            # idle session timeout
SESSION_MAX_PER_USER=10             # max simultaneous sessions (not yet enforced)
AUTH_ADMIN_USERNAME=admin           # bootstrap admin username (multi-user)
AUTH_ADMIN_PASSWORD=<secret>        # bootstrap admin password (env-only)
AUTH_DEMO_USERNAME=demo             # solo user's username (demo mode)
```

## Account Seeding

`src/db/seed.ts` seeds the default Assistant actor and demo solo user (if no admin exists):

- **Solo/demo:** `solo` user created on first run or `/api/demo-login`
  (username = `auth.demoUsername`). It is the instance owner (admin-equivalent).
- **Multi-user:** a bootstrap admin is seeded from
  `AUTH_ADMIN_USERNAME` / `AUTH_ADMIN_PASSWORD` when no admin exists (idempotent).
- **Self-service:** users register via `/api/auth/register` when
  `auth.registrationOpen=true`; new accounts get `role=user` (never admin).

Auth endpoints documented in `docs/spec/api-routes.md`.
Rate limiting: per-IP, hardcoded in middleware for MVP (see `docs/spec/auth-middleware.md`).
