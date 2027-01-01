<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Recursive Self-Improvement — Watchdog, Agent Loop & On-the-Fly Development

**Overview:** (see sections below)

**Status:** In Progress
**Status Note:** Filed 2026-09-27 from a one-week sweep of `dev` commits (2026-09-20 -> 2026-09-27), `.plan/backlog-archive.md` open queues, and recurring failure clusters surfaced in the worktree log. Cross-references the existing `epic-resource-provision.md` (programmatic compute), `epic-testing-qa.md` (failure modes), `epic-code-quality.md` (size-debt cycle), and `epic-benchmark-ci-regression.md` (perf gates). No overlap with `epic-resource-provision.md` — that epic provisions **external** compute/credentials; this epic covers the **internal** watchdog + agent development loop that operates on `loop-lore` itself. Work started 2026-11-20: smoke gate landed on dev (`29812b82b`); watchdog supervisor slice landed in worktree `rsi-watchdog-supervisor` (`0278e607f`).

**Priority:** High
**Effort:** Very High
**Type:** Infrastructure Epic
**Tags:** watchdog, supervisor, agent, agentic-development, on-the-fly, hot-reload, self-heal, sandbox, ci, cicd, observability, automation, programmatic-api, dev-loop

## Summary

`loop-lore` ships its own runtime, its own CI pipeline (`.github/workflows/{ci,release,deploy}.yml`), its own plan/issue tracker (`.plan/`), and its own agent harness (`giwt`, `omp`, `bun run check`). It **does not** ship the loop that lets it **fix itself**: the only thing watching the running server is an external sysadmin or a human agent running `giwt` from another terminal, and the only "improvement" cycle is *commit -> push -> CI -> merge -> restart*.

This epic closes that loop. It has three coordinated parts:

1. **Watchdog** — a process supervisor (systemd-style) that lives in the repo, runs the server, restarts on crash, exposes health/liveness/readiness probes, persists crash telemetry, and surfaces "watchdog detected X consecutive failures" as a structured log + admin UI page. Reference patterns: `systemd`, `pm2`, `foreman`, `overmind`, `forego`, Docker `HEALTHCHECK`, Kubernetes probes.

2. **Agent Development Loop** — a programmatic API surface (`/api/v1/agent/*`) that lets an authorized agent (the existing `omp` harness, `giwt`, or a third-party supervisor like **OpenClaw**, **Hermes Agent**, or **OpenCode**) spawn a worktree, write a patch, run `bun run check` against it, surface the report, and merge — **all without leaving the running instance**. This is the "assistant/agent able to do improvement and development of application on the fly" requirement.

3. **CI/CD Tightening** — promote the existing ad-hoc `bun run check` gate into a continuous loop: smoke gate that runs every commit (sub-minute), heavy gate that runs nightly + on PR, watchdog-driven gate that runs whenever the watchdog detects a crash.

Reference external patterns surveyed 2026-09-27: **OpenClaw** (open-source agentic desktop pet — supervisor pattern), **Hermes Agent** (Nous Research — agent harness), **OpenCode** (sst/opencode — TUI coding agent), **omp** (this project's own harness), **GitHub Copilot Coding Agent**, **Devin**, **Claude Code**. The common pattern is: *agent receives task -> agent edits file -> agent runs check -> agent surfaces report -> human/auto merges*.

## Why now

Sep-2026 weekly sweep (`.plan/backlog-archive.md`, `.plan/backlog-archive.md`, worktree log `tree/`) shows the same classes of bug recurring every week:

| Pattern                              | Recent examples (Sep-2026)                                                                                                                                                              | Watchdog/agent fix                                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Alpine hydration aborts**          | `BUG-alpine-init-hydration` — `Object.defineProperty on non-object` x12+ in `htmx-alpine.browser.ts`                                                                                     | Watchdog catches browser-test crash; agent regenerates the test against `chatState()` contract and patches the missing template vars. |
| **Telemetry PII / hash mismatch**    | `BUG-telemetry-stores-raw-client-body`, `BUG-analytics-per-user-routes-filter-telemetry-events-by-raw-ids`, telemetry `chatId` drift                                                    | Watchdog emits `telemetry_hash_drift` alert; agent opens ticket, writes regression test, patches `trackTelemetry()`.                     |
| **Idempotency / concurrency races**  | `BUG-chat-swipe-index-race`, `BUG-register-non-atomic`, idempotency user-scope `c1cd4d8b`, `BUG-idempotency-table-backend`                                                                | Watchdog stress-runs the failing endpoint; agent patches the shared `idempotency.ts` once (root cause) instead of every caller.          |
| **Size-strict debt regrowing**       | `TASK-size-strict-debt` closed 2026-08-12, regressed by Sep-2026 growth; `TASK-promote-size-check-to-ci` open                                                                             | Watchdog blocks PRs that re-grow offenders; agent opens a `TASK-split-*` ticket automatically when threshold breached.                   |
| **Plan-sync orphan creation**        | `BUG-plan-sync-fix-mass-creates-orphan-git-issues-for-placeholder`, `TASK-unified` (placeholder)                                                                                         | Watchdog runs `bun run plan:validate` on a cron; agent closes placeholder tickets; no more orphan issues.                                |
| **Stale playwright config**          | `playwright.config.ts` is dead config; `bun test` runner never reads it; hundreds of fixed `page.waitForTimeout` sleeps                                                                  | Watchdog detects flake rate > N% in nightly run; agent opens migration ticket + applies web-first polling.                              |
| **Coverage below-floor modules**     | `TASK-license-compliance-gate` done but per-module coverage floor (80%) still has offenders; waiver tickets accumulating                                                                 | Watchdog emits a coverage report on every commit; agent opens per-module lift tickets and auto-files them.                              |

These are **exactly the bug classes a watchdog + agent loop is good at**: detect -> diagnose -> patch -> verify -> merge. Every one of them currently requires a human (or a separate agent session) to open the ticket, write the patch, run `bun run check`, and merge. The epic compresses that to a **closed loop**.

## Core Problems

### 1. No supervisor in the loop

`src/server/start.ts` registers `SIGTERM/SIGINT/SIGHUP/uncaughtException/unhandledRejection` and exits. There is no watchdog. If the server crashes, **nothing restarts it**; the user (or `deploy/Caddyfile` + `deploy/docker-compose.yml`) is expected to. `deploy/docker-compose.yml` already has `restart: unless-stopped` (verified 2026-09-27) but the **bare-metal / local-dev** path is unsupervised: a `bun run dev` session ends with a stack trace and a dead terminal.

Symptoms today:
- `uncaughtException` -> process exits -> `bun run dev` shell dies -> human restarts.
- Crash telemetry is logged to stdout/DB but **no agent is listening**.
- Restart-required config changes (per `REQUIRES_RESTART_KEYS`) require a human to `Ctrl-C` + restart.

### 2. No programmatic surface for an agent

`loop-lore` has a rich REST + SSE surface for the chat product. It has **no surface** for an authorized agent to:
- spawn a worktree on a live instance,
- write a patch and have it applied,
- run `bun run check` programmatically and stream the report,
- merge a ticket (`giwt finalize`) without an interactive terminal,
- close a ticket / open a new one.

The closest existing capability is `giwt commit-wt`/`giwt finalize`, both of which require a TTY (GPG signing pinentry). An agent on a remote machine has neither.

### 3. CI/CD is a one-shot pipeline, not a loop

`.github/workflows/{ci.yml,release.yml,deploy.yml}` are push/PR-triggered. There is:
- no **continuous** smoke gate (every minute, every commit hash),
- no **nightly** heavy gate (the full `bun run check` + e2e + browser + perf-regression),
- no **watchdog-driven** gate (post-crash verification),
- no **pre-merge** smoke gate beyond the existing `pr-checks.yml`.

The existing `dev-release.yml` workflow runs on push to `dev`; it is not a continuous loop.

### 4. Plan-tooling is partially agentic

`giwt` already drives a lot of agent-side workflow (worktree, ticket, finalize, sync, abort). It is **TTY-bound** (GPG signing) and **CLI-only**. A remote agent can call `giwt` over `ssh` only if it has a TTY-forwarding chain. The epic makes `giwt`-equivalent operations available over HTTP for authorized agents.

## Design

### Part A — Watchdog (in-repo process supervisor)

The watchdog is a separate process that spawns and supervises the loop-lore server. It runs `bun run server` (or `bun run dev`) as a child process, captures stdio, polls health, and restarts on crash with exponential backoff. State transitions are persisted to a `watchdog_events` table for post-mortem and an admin surface.

Key modules (new):
- `src/server/watchdog/supervisor.ts` — process spawn, stdio capture, restart loop.
- `src/server/watchdog/health-probe.ts` — HTTP probe against `GET /health` (new).
- `src/server/watchdog/state.ts` — state machine + restart policy.
- `src/server/watchdog/events.ts` — sink to `watchdog_events` table + logger.
- `src/server/watchdog/cli.ts` — `bun run watchdog` entrypoint.
- `src/server/health.ts` — `/health` (liveness) + `/ready` (readiness) handlers.

Design constraints (verified against `src/server/start.ts:154-247`, signal handlers at :219-246):
- **No double-init**: when running under watchdog, `start.ts` does NOT register `uncaughtException` -> `shutdown` -> `process.exit(0)` (the supervisor owns the lifecycle). A new env var `LOOP_LORE_WATCHDOG=1` flips that branch.
- **No GPG blocking**: the watchdog does **not** sign on behalf of agents — signing stays agent-side (see Part B).
- **No secrets on disk**: watchdog tokens live in `~/.omp/agent/managed-skills` (existing path) or `LOOP_LORE_WATCHDOG_TOKEN` env var.

### Part B — Agent Development Loop

The agent API exposes `giwt`-equivalent operations over HTTP for authorized agents. The flow is: agent submits a task, server spawns a worktree, agent writes a patch, server runs gates and streams progress, agent commits (GPG delegated), agent finalizes.

Key modules (new):
- `src/agent/api/router.ts` — Elysia router for `/api/v1/agent/*`.
- `src/agent/api/auth.ts` — token scope check (`agent:worktree`, `agent:check`, `agent:commit`, `agent:finalize`).
- `src/agent/api/worktree.ts` — calls `giwt new` via subprocess (or directly via `scripts/worktree/index.mjs` — TTY-free path).
- `src/agent/api/check.ts` — invokes `bun run check --gates <csv>`; streams progress over SSE.
- `src/agent/api/commit.ts` — invokes `giwt commit-wt`; GPG signing delegated to agent-side `giwt gpg-unlock`.
- `src/agent/api/finalize.ts` — invokes `giwt finalize`; abort handling per `giwt abort --dry-run` semantics.
- `src/agent/api/sandbox.ts` — limits: max concurrent worktrees, max disk per worktree, max patch size.

**Constraint (per `AGENTS.md` GPG section):** preserve agent-side signing. NEVER store passphrase on server. Signing stays agent-side via `giwt gpg-unlock`.

### Part C — CI/CD Loop Tightening

- **Smoke gate** — `bun run smoke` (new script): typecheck + lint + md-lint + 1 representative e2e. Target <=60s wall-clock.
- **Heavy gate** — existing `bun run check` + e2e + browser + perf-regression. Runs nightly on cron + on PR.
- **Watchdog gate** — new: when watchdog detects 3+ failures in 60s, run heavy gate against `dev` HEAD and emit a structured alert.
- **Pre-merge gate** — existing `pr-checks.yml` + size-strict (promote from `TASK-promote-size-check-to-ci`).

Reference: existing `tests/benchmarks/` + `scripts/run-benchmarks.ts` (perf-regression already wired by `epic-benchmark-ci-regression.md`).

### Part D — Sandbox & Safety

Per the user's global-target clause, the agent API MUST be sandboxed:

- **Auth** — scoped agent tokens, never long-lived admin tokens. Token rotation via `src/crypto/`.
- **Rate limit** — per-token and global; reuse `src/middleware/rate-limit.ts`.
- **Worktree isolation** — agent worktrees live under `tree/agent-<uuid>/`; cleanup job runs on finalize or 24h idle.
- **Patch size cap** — diff <= N KB per task; multi-file patches require explicit list.
- **No secrets in patches** — pre-commit hook scans patches for `.credentials.env`, `*.pem`, AWS keys, GitHub PATs.
- **No destructive ops without `confirm: true`**.
- **Audit trail** — every agent action logged to `agent_actions` table.

## Features

### Watchdog

- [x] Process supervisor (`src/server/watchdog/supervisor.ts`) — spawn, monitor, restart with backoff
- [x] Health/liveness/readiness probes — already shipped separately in `src/routes/liveness.ts` (`/health/live` + `/health/ready`, opt-in via `config.observability.health.*`); the watchdog reuses those routes and owns no second probe surface.
- [x] State machine (starting -> healthy -> degraded -> crashed -> stopping)
- [x] Crash telemetry persistence (`watchdog_events` table)
- [x] Admin surface (`GET /api/admin/watchdog`)
- [x] `bun run watchdog` CLI entrypoint
- [x] `deploy/docker-compose.yml` `restart: unless-stopped` already wired (verified 2026-09-27)

> **Scope collision (2026-11-20):** This epic owns process/watchdog lifecycle —
> spawn, health monitoring, restart backoff, and graceful-stop state transitions in
> `src/server/watchdog/`. `TASK-runtime-integrity-watchdog-crash-recovery`
> (`.plan/epics/epic-runtime-integrity-fail-safes.md:301`) and `TASK-swarm-supervisor`
> (`.plan/epics/epic-local-process-swarm.md:213`) **consume** supervisor state;
> neither owns a second supervisor.

### Agent Development Loop

- [ ] `POST /api/v1/agent/tasks` — submit a task (patch, check, commit, finalize) — no unified `/agent/tasks` route exists; the shipped equivalents are `/agent/worktrees` (`src/agent/api/worktree.ts:219`), `/agent/check` (`src/agent/api/check.ts:202`) and `/agent/tickets/{open,close,comment}` (`src/agent/api/tickets.ts:52,111,201`)
- [x] `POST /api/v1/agent/worktrees` — spawn a worktree (TTY-free path via `scripts/worktree/`)
- [x] `POST /api/v1/agent/check` — run gates; stream progress over SSE
- [ ] `POST /api/v1/agent/commit` — GPG-signed commit (delegated to agent)
- [ ] `POST /api/v1/agent/finalize` — `giwt finalize` (PTY-bound)
- [x] Token scope check (`src/agent/api/auth.ts`)
- [x] Sandbox (`src/agent/api/sandbox.ts`)
- [x] Audit trail (`agent_actions` table)

### CI/CD Loop

- [x] `bun run smoke` script — fast gate (target <=60s) — landed on dev `29812b82b`
- [x] `.github/workflows/smoke.yml` — every commit to `dev`/PR; 60s timeout — landed on dev `29812b82b`
- [x] `.github/workflows/nightly.yml` — full `bun run check` + e2e + browser + perf-regression
- [x] `.github/workflows/watchdog-gate.yml` — triggered by webhook from the watchdog on threshold breach — shipped: `.github/workflows/watchdog-gate.yml:4-6`, `src/server/watchdog/notify.ts:36-42`, `src/server/watchdog/boot.ts:57-60`
- [x] Promote `size:strict` to blocking (lands `TASK-promote-size-check-to-ci`) — shipped: `scripts/check/parallel/gate-table.mjs:199`, `scripts/check/parallel/gates.mjs:429` (registered blocking; absent from `ADVISORY_GATES` at `gate-table.mjs:283-313`)

### Observability

- [x] Watchdog events -> existing `src/telemetry/` + new `watchdog_events` table — shipped: `src/server/watchdog/transition-writer.ts:14,56-69` (telemetry `record()` mirror + `watchdog_events` insert), table `src/db/migrations/001_core.ts:420-432`
- [ ] Agent actions -> existing `src/notifications/` + new `agent_actions` table — partial: `agent_actions` table + audit trail ship (`src/db/migrations/010_agent.ts:48`, `src/agent/audit.ts:50-79`), but no agent-action notification trigger exists in `src/notifications/service/triggers.ts`
- [x] Health probe -> existing `src/admin/provider-health.ts` (extend) — shipped: `src/admin/provider-health.ts:242-257` (`getWatchdogHealth` over `watchdog_events`), wired `src/routes/admin/providers.ts:67,82`

### Documentation

- [x] `docs/ops/watchdog.md` — operations runbook — shipped: `docs/ops/watchdog.md:1-76` (exec-log query, threshold dispatch, weekly cluster-mining cron)
- [x] `docs/ops/agent-api.md` — API reference + auth model — shipped: `docs/ops/agent-api.md:13-45` (auth model), `:47-56` (shipped routes), `:114-118` (intentionally absent routes)
- [x] `docs/ops/ci-cd-loop.md` — gate matrix + failure handling — shipped: `docs/ops/ci-cd-loop.md:12-38` (gate matrix), `:40-58` (workflow triggers), `:116-129` (failure handling)

## Tasks (27)

| # | Ticket | Scope | Effort | Dependencies |
| - | ------ | ----- | ------ | ------------ |
| 1 | `TASK-recursive-self-improvement-watchdog-supervisor-process-spawn` | supervisor process + restart loop | High | — |
| 2 | `TASK-recursive-self-improvement-watchdog-state-machine-and-restar` | state machine + restart policy | Medium | #1 |
| 3 | `TASK-recursive-self-improvement-health-liveness-readiness-probes` | `/health`, `/ready` handlers | Low | — |
| 4 | `TASK-recursive-self-improvement-watchdog-events-table-and-telemet` | `watchdog_events` Kysely migration + telemetry sink | Medium | #1 |
| 5 | `TASK-recursive-self-improvement-agent-api-router-and-token-scope-` | `/api/v1/agent/*` router + auth scope | High | #3 |
| 6 | `TASK-recursive-self-improvement-agent-worktree-spawn-tty-free-and` | TTY-free `giwt new` path + sandbox | High | #5 |
| 7 | `TASK-recursive-self-improvement-agent-check-stream-bun-run-check-` | `bun run check` over SSE | Medium | #5, #6 |
| 8 | `TASK-recursive-self-improvement-agent-commit-and-finalize-gpg-del` | GPG-delegated `giwt commit-wt` + `giwt finalize` | High | #6 |
| 9 | `TASK-recursive-self-improvement-agent-actions-audit-table-and-sur` | `agent_actions` table + audit surface | Medium | #5 |
| 10 | `TASK-recursive-self-improvement-smoke-gate-fast-ci-loop` | `bun run smoke` + `.github/workflows/smoke.yml` | Medium | — |
| 11 | `TASK-recursive-self-improvement-nightly-heavy-gate-and-perf-regre` | `.github/workflows/nightly.yml` + perf-regression wiring | Medium | #10 |
| 12 | `TASK-recursive-self-improvement-watchdog-to-heavy-gate-webhook-tr` | watchdog -> heavy-gate webhook | Medium | #1, #11 |

### Extension tickets (#13-#19)

Filed 2026-09-27 from a research sweep of SASE (Hassan et al., arXiv:2509.06216) and the UCR RSI survey (Chen et al., arXiv:2607.07663). These close the data-acquisition loop (agent eyes), wire the agent API into real production routes, and add the SASE BriefingScript / MRP / N-version artifacts:

| # | Ticket | Scope | Effort | Dependencies |
| - | ------ | ----- | ------ | ------------ |
| 13 | `TASK-recursive-self-improvement-near-real-time-desktop-agent-play` | web-search + Playwright canvas runner + data-sink for agent | Large | #5, #7 |
| 14 | `TASK-recursive-self-improvement-deep-analysis-logging-and-telemet` | trace IDs + JSONL archive + sampling + logs TUI | Medium | #1, #5 |
| 15 | `TASK-recursive-self-improvement-sidecar-python-provider-for-custo` | Python sidecar provider adapter (TGI / vLLM / custom) | High | — |
| 16 | `TASK-recursive-self-improvement-merge-readiness-pack-generator-fr` | MRP schema wrapping `bun run check` output | Medium | #11 |
| 17 | `TASK-recursive-self-improvement-briefingscript-linter-pre-agent-t` | pre-agent ticket quality linter (SASE BriefingScript) | Medium | #5 |
| 18 | `TASK-recursive-self-improvement-evaluator-reliability-drift-detec` | flake / suspicious-pass / coverage-drift detector (UCR §5) | High | #16 |
| 19 | `TASK-recursive-self-improvement-n-version-patch-arena-determinist` | N-version patch arena + diversity-collapse detection (SASE §4.1) | High | #16, #18 |

### Expansion tickets (#20-#27)

Filed 2026-09-29 from harmonization + cross-project survey (OpenClaw, Hermes Agent, OpenCode, Copilot coding agent, Devin, Claude Code — see `../rsi-cross-project-inspiration.md`). These close Part B/D gaps (admin UI, token lifecycle, ticket-ops, task queue), automate the failure-cluster sweep, and add the self-error-check + dev-target-discovery loops:

| # | Ticket | Scope | Effort | Dependencies |
| - | ------ | ----- | ------ | ------------ |
| 20 | `TASK-recursive-self-improvement-weekly-failure-cluster-mining-cron` | weekly failure-cluster mining cron | Medium | #1, #4 |
| 21 | `TASK-recursive-self-improvement-watchdog-admin-ui-page-get-api` | watchdog admin UI page + GET /api/admin/watchdog | Medium | #1, #3, #4 |
| 22 | `TASK-recursive-self-improvement-agent-token-lifecycle-issuance-rotation-rev` | agent token lifecycle issuance/rotation/revocation via src/crypto 24h TTL | Medium | #5, #9 |
| 23 | `TASK-recursive-self-improvement-secrets-in-patch-pre-commit-scanner` | secrets-in-patch pre-commit scanner | Low | #8 |
| 24 | `TASK-recursive-self-improvement-agent-ticket-ops-endpoints-open-close-comment` | agent ticket-ops endpoints open/close/comment | Medium | #5, #9, #17, #22 |
| 25 | `TASK-recursive-self-improvement-agent-task-queue-concurrency-caps-worktree` | agent task queue concurrency caps + worktree GC 24h idle | Medium | #6, #9 |
| 26 | `TASK-recursive-self-improvement-self-error-check-loop-targeted-repro-befo` | self-error-check loop targeted repro before full check recorded in MRP | Medium | #7, #8, #16 |
| 27 | `TASK-recursive-self-improvement-dev-target-discovery-miner-over-backlog` | automated dev-target discovery miner over .plan/backlog scoring RSI-suitable tasks | Medium | #20, #24 |

> **Correction (2026-12-04):** Ticket #20 (`TASK-recursive-self-improvement-weekly-failure-cluster-mining-cron`) is already running at `src/cron/jobs.ts:357-382` (`rsi.failure-cluster-mining`, weekly `0 4 * * 0`, enabled) — its premise is amended in the ticket. The other rows above are untouched and still need individual verification.

## Files

- `src/server/watchdog/{supervisor,state,events,health-probe,cli}.ts` — new
- `src/server/health.ts` — new
- `src/agent/api/{router,auth,worktree,check,commit,finalize,sandbox}.ts` — new
- `src/db/migrations/NNN_rsi_watchdog_events.ts` — new (append-only; next sequential number)
- `src/db/migrations/NNN_rsi_agent_actions.ts` — new (append-only; next sequential number)
- `scripts/smoke.ts` — new
- `.github/workflows/{smoke,nightly,watchdog-gate}.yml` — new
- `docs/ops/{watchdog,agent-api,ci-cd-loop}.md` — new
- `deploy/docker-compose.yml` — extend with watchdog profile

## Cross-references

- **Parent epic:** none (this is a new infrastructure epic).
- **Siblings:**
  - `epic-local-process-swarm.md` — its supervisor (planned `src/swarm/`, generalizing `ServerExternalManager` in `src/services/server-external-manager/`) owns in-host process allocation/routing (core + workers); this epic's watchdog owns server liveness/restart/alerts and the crash→agent-fix loop. Boundary: one hierarchy — the watchdog runs under (or alongside) the swarm supervisor, never a second competing supervisor.
  - `epic-cicd-pipeline.md` — owns gate contents (quality gates → test pyramid → benchmark-regression via `ci.yml` + `scripts/check-parallel.mjs`); this epic's Part C owns loop cadence only (new `smoke.yml`/`nightly.yml`/`watchdog-gate.yml` triggers) without redefining gates.
  - `epic-observability-telemetry.md` — owns telemetry sinks + admin analytics dashboard; this epic's `watchdog_events`/`agent_actions` tables are producers emitting into those sinks.
  - `epic-logging-telemetry.md` — owns log levels, canonical JSONL, transports (`src/logger/`); the watchdog/agent log via `log.fatal`/`log.info` through that layer, never a parallel logger.
  - `epic-federation-swarm-sync.md` — owns cross-instance CRDT/multi-writer sync; multi-instance watchdog (Open Question #5) stays deferred until its swarm-mode reconciliation lands — single-instance watchdog only in this epic.
  - `epic-security-sandboxing.md` — owns sandbox mechanism (planned `src/security/sandbox/` + prompt-injection defense + execution audit per that epic's tree); this epic's `src/agent/api/sandbox.ts` (new) owns agent policy (worktree caps, patch-size cap, `confirm: true`, `agent_actions` audit rows) built on those primitives once landed.
  - `epic-resource-provision.md` — provisions **external** compute/credentials/quota; this epic covers the **internal** watchdog + agent loop and only consumes the provider-registry facade, never provisions capacity.
  - `epic-benchmark-ci-regression.md` — owns perf thresholds + `bench:ci` (`scripts/run-benchmarks.ts`, `tests/benchmarks/`) + `perf-regression.yml`; the nightly gate invokes them and blocks on their verdicts without redefining metrics.
  - `epic-testing-qa.md` — supplies failure modes that the watchdog catches.
  - `epic-code-quality.md` — supplies size-strict + lint gates that the smoke gate promotes.
  - `epic-release-010.md` — release process; the watchdog gate + finalize hook into it.
  - `epic-api-versioning.md` — `/api/v1/agent/*` lives under the same `/api/v1` prefix (routes currently unversioned; this epic follows whichever prefix that epic lands).
  - `epic-api-rate-limiting.md` — agent API rate-limited per-token via `src/middleware/rate-limit.ts` (`createRateLimiter`); note its limiter is per-process in-memory (local-process-swarm B4), so multi-process deployments need that epic's shared-store follow-up.
- **Tickets to merge into this epic on completion:** `TASK-promote-size-check-to-ci`, `BUG-alpine-init-hydration`, `BUG-plan-sync-fix-mass-creates-orphan-git-issues-for-placeholder`.

## Open Questions

1. **Agent API auth model** — scoped tokens vs. OAuth-style bearer? Recommend scoped tokens (admin-issued), 24h TTL.
2. **Sandbox boundary** — `tree/agent-<uuid>/` (recommended) vs. ephemeral git worktree outside the repo?
3. **Smoke gate budget** — 60s wall-clock on `ubuntu-latest` cold runner is tight; might need 90s. Verify with first run.
4. **Watchdog gate trigger** — webhook from watchdog -> `.github/workflows/watchdog-gate.yml` (uses `repository_dispatch` event).
5. **Multi-instance watchdog** — defer to P6+ unless federation lands first.
6. **External agent SDK** — recommend TS-first (matches repo), Python second, Go later.

## References

- External patterns surveyed (2026-09-27):
  - **OpenClaw** — agentic desktop pet; supervisor + watchdog pattern
  - **Hermes Agent** (Nous Research) — agent harness + sandboxing
  - **OpenCode** (sst/opencode) — TUI coding agent + worktree management
  - **omp** (this project's harness) — `giwt`, `omp`, agent-side tooling
  - **GitHub Copilot Coding Agent**, **Devin**, **Claude Code** — closed-loop coding agents
- Internal:
  - `AGENTS.md` GPG signing — preserve agent-side signing constraint
  - `src/server/start.ts:156,221-248` — server lifecycle (`REQUIRES_RESTART_KEYS` note at :156, defined in `src/admin/config-keys.ts` and re-exported via `src/admin/config.ts`; SIGTERM/SIGINT/SIGHUP/uncaughtException/unhandledRejection handlers at :221-248); new watchdog hooks in here
  - `.github/workflows/{ci,release,deploy}.yml` — existing CI surface to extend (repo also has `pr-checks.yml`, `dev-release.yml`; `scripts/check-parallel.mjs` is the gate runner)
  - `scripts/worktree/index.mjs` — TTY-free agent path: thin shim delegating to the `index.ts` dispatcher (all worktree commands)
  - `scripts/check-parallel.mjs` — gate runner; new smoke + watchdog gates extend it
  - `deploy/docker-compose.yml` — `restart: unless-stopped` already wired
  - `src/middleware/rate-limit.ts` — reuse for agent API rate limit (`createRateLimiter`)
  - `src/crypto/` — key management + rotation (`smk.ts`, `key-rotation/`); agent-token issuance/rotation to be defined here (no token helper exists yet)
  - `src/notifications/service/` (`triggers.ts`, `service.ts`) — in-app notification surface for watchdog alerts (no outbound webhook delivery exists yet; add-or-reuse decision at implementation)
  - `src/admin/provider-health.ts` — extend for watchdog health surface

## Harmonization note — 2026-09-29

Verified every cited seam against the tree (`grep`/`read`): `src/server/start.ts` handlers at :221-248 (SIGHUP guarded on non-Windows), `REQUIRES_RESTART_KEYS` defined in `src/admin/config-keys.ts` / re-exported via `src/admin/config.ts`, `restart: unless-stopped` on all three `deploy/docker-compose.yml` services, `createRateLimiter` in `src/middleware/rate-limit.ts`, `scripts/check-parallel.mjs` present, `tests/benchmarks/` + `scripts/run-benchmarks.ts` present, `src/admin/provider-health.ts` present, `scripts/worktree/index.mjs` confirmed as thin shim over `index.ts` dispatcher. Three refs sharpened: `src/crypto/` has no agent-token helper yet (key mgmt + rotation only — issuance to be defined); `src/notifications/` has no outbound webhook delivery (in-app `service/triggers.ts` only — add-or-reuse decision deferred to implementation); `.github/workflows/` also contains `pr-checks.yml` + `dev-release.yml` beyond the three named. Deliberate overlaps kept: watchdog-under-swarm-supervisor hierarchy (no second supervisor), Part C cadence-only over cicd-pipeline gate contents, `watchdog_events`/`agent_actions` as producers into observability/logging sinks, single-instance watchdog until federation-swarm sync lands, agent policy in this epic over security-sandboxing mechanism, internal loop vs resource-provision external capacity, nightly invoking (not redefining) benchmark-ci-regression thresholds.


git issue: 42bbf1a
