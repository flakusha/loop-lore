<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Agent API (RSI)

The `/api/v1/agent/*` surface is the shipped recursive-self-improvement agent
interface. Mounted by `agentApiRoutes` under `/api/v1`
(`src/agent/api/router.ts:44-107`; mounted via
`src/routes/v1/standalone-surface.ts:23,51`). This
page documents the shipped surface only; see [the CI/CD loop](./ci-cd-loop.md)
for the check runner the `check` route drives.

## Auth model

- **Bearer, one scope per token.** Wire prefix `llra_`
  (`src/agent/api/auth.ts:38-42`); 32 random bytes → 43 unpadded base64url
  chars. `AgentTokenScope` is the five-value capability vocabulary shared by
  the DB CHECK and the `requireAgentScope` guard
  (`src/db/enums-core/agent-tokens.ts:8-22`).
- **Lifetime.** 24h default when a mint omits `ttlMs`; overrides are positive
  finite milliseconds (`src/agent/api/auth.ts:47-54`,
  `src/routes/admin/agent-tokens.ts:28-37`).
- **Storage.** Only the SHA-256 hex fingerprint is persisted
  (`hashAgentToken`, `src/agent/api/auth.ts:80-89`); plaintext exists only in
  the mint response (`src/routes/admin/agent-tokens.ts:8-14,104-105`).
- **Budgets.** 60 req/min per token, 600 req/min global, both in a 60s window
  (`AGENT_RATE_LIMITS`, `src/agent/api/auth.ts:56-63`;
  `src/agent/api/router.ts:16-17`). Global is consumed first so one token
  cannot starve the shared window (`src/agent/api/auth.ts:249-261`); 429s
  carry `X-RateLimit-*` headers (`src/agent/api/auth.ts:188-194`).
- **Fail closed.** Missing, unknown and revoked tokens all return 401; the
  message only distinguishes presence ("agent token required" vs "invalid
  agent token") (`src/agent/api/auth.ts:223-247`). An off-scope token gets
  403 "token lacks required scope" (`src/agent/api/auth.ts:275-291`).
- **Audit.** Every guarded request records `agent_actions` (`denied`,
  `rate_limited`, `forbidden`, `allowed`). Accepted requests carry an audit id
  closed with success/failure and duration by `onAfterHandle` / `onError`
  (`src/agent/api/auth.ts:221-230,293-302`; `src/agent/api/router.ts:66-88`).

| Scope tier       | Grants                                               |
| ---------------- | ---------------------------------------------------- |
| `agent:worktree` | spawn/read/preflight TTY-free worktrees              |
| `agent:check`    | stream a check run and read persisted check report   |
| `agent:commit`   | GPG-signed commit in an owned worktree                |
| `agent:finalize` | signed finalize in an owned worktree                  |
| `agent:tickets`  | open/close/comment tickets, create/list/update tasks  |

## Shipped routes

| Method | Path                      | Guard            | Request → response                                                                 |
| ------ | ------------------------- | ---------------- | ---------------------------------------------------------------------------------- |
| GET    | `/api/v1/agent/whoami`    | any valid token  | → `{ data: { tokenId, scope } }` (`src/agent/api/router.ts:89-104`)                 |
| POST   | `/api/v1/agent/worktrees` | `agent:worktree` | `{ branch, base? }` → 201 `{ data: { worktreeId, path, branch } }` (`worktree.ts:120-193`) |
| POST   | `/api/v1/agent/check`     | `agent:check`    | `{ worktreeId, gates?, timeoutMs? }` → SSE stream (`check.ts:199-259`)             |
| GET    | `/api/v1/agent/check/report` | `agent:check` | `?worktreeId&latest=1` or `?runId` → persisted check-report digest             |
| GET    | `/api/v1/agent/worktrees/status` | `agent:worktree` | `?worktree=` → read-only worktree/finalize/ledger status                      |
| GET    | `/api/v1/agent/worktrees/preflight` | `agent:worktree` | `?worktree` / `?branch&action&base` → blockers, warnings, nextAction      |
| POST   | `/api/v1/agent/commit`    | `agent:commit`   | GPG-signed commit through pinned giwt with secret-scan preflight              |
| POST   | `/api/v1/agent/finalize`  | `agent:finalize` | signed finalize through pinned giwt                                           |
| POST   | `/api/v1/agent/tickets/open`, `/close`, `/comment` | `agent:tickets` | `.plan` ticket lifecycle                                       |
| POST   | `/api/v1/agent/tasks/create`, `/list`, `/update` | `agent:tickets` | agent task ticket lifecycle                                    |

`whoami` uses `requireAgentToken` (scope-agnostic identity probe); the other
two use `requireAgentScope` (`src/agent/api/auth.ts:308-332`).

### Worktree spawn

`POST /api/v1/agent/worktrees` runs TTY-free
`git worktree add -b <branch> <path> [<base>]` with stdin closed; it never
touches GPG state or calls `giwt gpg-unlock`
(`src/agent/api/worktree.ts:50-76,113-193`). `branch` and `base` must be plain
git ref names — no options, no `..` traversal
(`REF_RE`, `src/agent/api/worktree.ts:29-30,126-132`). The worktree lands in
`tree/agent-<uuid>/` and is registered in `rsi_agent_worktrees` with its
measured size (`src/agent/api/worktree.ts:137-158`). Sandbox caps: per-token
capacity (429 `capacity_exceeded`, `Retry-After: 60`) and a 500MB directory
cap that removes the worktree and returns 413 `worktree_too_large`
(`src/agent/api/worktree.ts:101-108,134-148`; `src/agent/api/sandbox.ts`).

### Check stream

`POST /api/v1/agent/check` resolves `worktreeId` only for the calling token
with `removed_at is null`, so another token's id is indistinguishable from an
unknown one (404) (`src/agent/api/check.ts:215-225`). `gates` is an optional
plain CSV of gate names (`GATES_RE`, `src/agent/api/check.ts:22-23,211-213`);
`timeoutMs` is clamped to 1s–30min, 10min default
(`src/agent/api/check.ts:25-27,227-230`). SSE emits one event per
`PASS:` / `FAIL:` / `SKIP:` / `ADVISORY:` verdict line plus a final event
whose status matches the child exit code; the summary reads
`.tmp/check-report.json` (`src/agent/api/check.ts:4-8,62-74,82-192`).

## Error codes

Routes return the shared JSON error envelope `{ error, code, meta }`
(`jsonError`, `src/routes/http-utils/errors.ts:53-69`, with `code` from the
status mapping at `errors.ts:27-42` unless overridden) and optionally `data`.
Worktree spawn is the exception: sandbox refusals and `AgentWorktreeError`
replies use `{ error: <code>, message, ... }` (`capacity_exceeded` adds
`position` and `retryAfterSec`; `src/agent/api/worktree.ts:190-210,254-257,271-277`),
and the auth guard's 429 is a bodyless response carrying `X-RateLimit-*`
headers (`src/agent/api/auth.ts:212-217`).

| Status | Code / message |
| ------ | -------------- |
| 400 | `BAD_REQUEST` — spawn "branch/base must be a plain git ref name" (`worktree.ts:230-235`); "gates must be a plain comma-separated gate list" (`check.ts:248-250`); "stored worktree branch is not a plain ref" (`commit.ts:193-195`; `finalize.ts:69-71`); "provide exactly one of message or messageFile" / "messageFile must be inside the repository" (`commit.ts:199-205`); "finalize requires confirm: true" (`finalize.ts:56-58`); ticket slug/resolution/reference validation (`tickets.ts:61-67,133-158,236-250`); task slug/status/Done validation (`tasks.ts:113-116,224-236,252-258`); status/preflight identifier, ref, action and target checks (`worktree-status-routes.ts:49-55,127-152`; `worktree-status.ts:66-74`) |
| 401 | `UNAUTHORIZED` — "agent token required" / "invalid agent token" (`auth.ts:255,269`) |
| 403 | `FORBIDDEN` — "token lacks required scope" (`auth.ts:313`); "Only the filing agent may close this ticket" / comment on this ticket (`tickets.ts:165,257-260`); "Only the filing agent may update this task" (`tasks.ts:240`) |
| 404 | `NOT_FOUND` — "Unknown agent worktree" (`check.ts:262,329`; `commit.ts:192`; `finalize.ts:68`); "Check report digest not found: …" (`check.ts:355-362`); "Ticket not found" (`tickets.ts:173,268`); "Task not found" (`tasks.ts:246`); "unknown or foreign worktree" (`worktree-status.ts:178` via `worktree-status-routes.ts:49-55`). Spawn answers `base_unresolvable` instead when the base ref does not resolve after one fetch (`worktree.ts:127-131`) |
| 409 | `CONFLICT` — tickets "Ticket already exists" (`tickets.ts:74`), "Blocked tickets cannot be closed" (`tickets.ts:183`), "Ticket has open blockers" (`tickets.ts:191`); tasks "Task already exists" (`tasks.ts:120`) and "Briefing scored … pass force=true" (`tasks.ts:127-134`, `data: { score, verdict, suggestions }`); spawn `worktree_spawn_failed` (`worktree.ts:159-163`) |
| 413 | `worktree_too_large` — worktree exceeds 500MB (`worktree.ts:254-257`) |
| 422 | `VALIDATION_ERROR` — request body/query schema validation (`errors.ts:34`); commit "patch exceeds the …-byte agent commit cap" (`commit.ts:224-230`, `data: { bytes, limit }`) and "patch contains credential material — commit refused" (`commit.ts:239-245`, `data: { hits }`); tasks "Task has no Status header" (`tasks.ts:266-269`) |
| 429 | `capacity_exceeded` + `Retry-After: <sec>` (`worktree.ts:197-210`, `position`/`retryAfterSec` in body); rate limit bodies with `X-RateLimit-*` (`auth.ts:212-217,274-296`) |
| 500 | `SERVER_ERROR` — "Agent context missing" (`worktree.ts:227`; `check.ts:240,310`; `commit.ts:181`; `finalize.ts:53`; `tasks.ts:105,217`); "worktree spawn failed" (`worktree.ts:279-282`); "stored worktree path escapes the repository" (`commit.ts:207-209`); check runner start error / "check failed to start" (`check.ts:273-278`); "could not read worktree status" (`worktree-status-routes.ts:49-55`) |
| 503 | `SERVICE_UNAVAILABLE` — "GPG unlock failed"/unlock error (`commit-credentials.ts:57-67`; `finalize.ts:87-94`); "could not read the worktree patch for the secret scan — refusing to commit unscanned" (`commit.ts:216-220`); giwt start failure (`commit.ts:258-265`; `finalize.ts:107-112`); giwt signing block or non-zero exit (`commit.ts:143-152,267-269`; `finalize.ts:114-116`, `data: { detail }`); "giwt commit-wt returned no commit hash — refusing to report success" (`commit.ts:271-278`). Spawn answers `gpg_unlock_required` — unlock GPG in the agent's own session, then retry (`worktree.ts:150-156`) |

## Admin token lifecycle

`POST /api/v1/admin/agent-tokens` mints and
`DELETE /api/v1/admin/agent-tokens/:id` revokes. Both require a user session
with `can("admin.system")`; agent-token principals cannot reach this surface
(`src/routes/admin/agent-tokens.ts:8-16,83-88,125-130`). Mint returns
`{ id, scope, expiresAt, token }` once — the only plaintext copy — and writes
an audit row; revoke stamps `revoked_at` (idempotent, 404 for unknown id)
(`src/routes/admin/agent-tokens.ts:92-105,132-155`). Rotation is revoke +
re-mint, never an in-place hash update
(`src/routes/admin/agent-tokens.ts:11-14`).

## Read-only diagnostics

`GET /api/v1/agent/worktrees/status`, `/worktrees/preflight` and
`/check/report` are read-only diagnostics for the `lolo harness worktrees`,
`lolo harness worktrees preflight` and `lolo harness check report` CLI
commands; the check report digest is persisted by the check runner and
queried by `runId`, `worktreeId` or `latest=1`.
