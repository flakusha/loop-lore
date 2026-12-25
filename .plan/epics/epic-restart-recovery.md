<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Restart Recovery — Post-Crash Reconciliation of In-Flight Work

**Status:** In Progress
**Status Note:** implemented on branch `restart-recovery` — core sweeps (`e8f1f8863`, `20f98822b`) and all four follow-up tickets (instance scoping `34df85c13`, provider validation `81e971653`/`21ed3f513`, journaled job stores `d37a721fb`/`9ff2292f1`, harness recovery logging `4ca4b3320`/`b485abf0b`); worktree-only, not landed; one follow-up ticket remains open (rows of retired or renamed instances)
**Priority:** High
**Effort:** Medium
**Type:** Feature Epic
**Tags:** resilience, recovery, restart, boot, jobs, async, ivss, generation
**Overview:** After a crash or restart, durable rows in in-flight states must reach a terminal state before the traffic gate opens. This epic owns the boot-time restart-recovery registry, the terminal boot sweeps over the durable generation/request stores, and the follow-up work that makes interrupted work retryable or provider-validated.

## Problem

After a crash or restart a durable row can stay in an in-flight state that no live process owns: generation attempts answer idempotent retries with a permanent 409, async request results stay pending forever, IVSS fragments can never be claimed again. Before this epic only emotion-avatar jobs and the harness turn queue were reconciled at boot.

## Ground truth

| Store | Durable | In-flight states | Boot reconciliation | Owner |
| --- | --- | --- | --- | --- |
| `generation_jobs` (emotion-avatar kind) | DB | `running` | swept -> `failed` with `restart_interrupted`, cache rebuilt (shipped) | [TASK-emotion-avatar-job-restart-reconciliation.md](../tickets/TASK-emotion-avatar-job-restart-reconciliation.md) |
| `harness_queue_turns` | DB | `queued`, `running` | this instance's `running` -> `failed`/`Interrupted`, then `queued` drained (shipped, instance-scoped via `owner_slug`) | [BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md](../tickets/BUG-harness-queue-boot-recovery-fails-other-instances-inflight-t.md) |
| `generation_attempts` | DB | `pending`, `processing`, `streaming` | swept -> `failed` (this epic) | [TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md) |
| `request_results` | DB | `pending`, `in_progress` | swept -> `failed` (this epic) | [TASK-async-request-results-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-async-request-results-interrupted-by-restart-fail-at-boot.md) |
| `scenario_fragments` | DB | `queued`, `running` | a `running` fragment whose stored ComfyUI prompt id finished is adopted at boot; the rest swept -> `failed`, scene -> `failed` (this epic) | [TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md) |
| `mesh_outbox`, `mesh_reservations` | DB | `pending`, `reserved` | none needed — time-based cron drain and lease expiry are crash-safe | — |
| video jobs, matting jobs, builder runs, export-SSE jobs | journaled in `background_jobs` (`020_background_jobs`) | `deferred`, `running` | a parked deferred video job is resumed from its durable row at boot; every other interrupted job is restored as `failed` (follow-up wave) | [TASK-durable-video-matting-builder-and-export-job-stores-survive-.md](../tickets/TASK-durable-video-matting-builder-and-export-job-stores-survive-.md) |
| managed external servers | — | — | probe-miss restart with backoff and a restart budget (shipped in `src/services/server-external-manager/supervise.ts`) | [TASK-external-process-survivability-pause-and-restart-on-crash.md](../tickets/TASK-external-process-survivability-pause-and-restart-on-crash.md) |

## Goals

1. One boot-time registry `src/server/restart-recovery.ts` every boot sweep registers with.
2. Every durable in-flight store reaches a terminal state before the traffic gate opens.
3. Interrupted work becomes retryable wherever a durable re-entry point exists.
4. One structured summary log line carrying every reconciler's counts.

## Design

Contract `RestartReconciler { id, run(context) -> Promise<ReconcileCounts> }`. Reconcilers run sequentially and are awaited; a rejection propagates — boot must not continue on a dead store. The registry runs in `src/server/start.ts` after migrations and before seeding/serve. Sweeps are instance-scoped through `owner_slug`: the booting instance fails only its own rows plus ownerless rows; a sibling's rows are live work and are never touched. They are terminal except two cases — a parked deferred video job is resumed from its `background_jobs` row, and an IVSS fragment whose stored ComfyUI prompt id finished is adopted at boot; emotion-avatar jobs and harness turns are failed without asking the provider because completion is not observable, and the request store holds no job descriptor. The runtime is always SQLite and a declared multi-instance setup is rejected; sharing one `LOOP_LORE_DB_PATH` across processes stays warn-only, so owner scoping covers the reachable shared-database configuration.

## Non-goals

- Database integrity and safe mode (`epic-runtime-integrity-fail-safes.md`)
- Backup/restore (`epic-database-backup-recovery.md`)
- Transactional outbox (`epic-data-integrity-acid.md`)

## Scope boundaries

| Epic | Owns | Relationship |
| --- | --- | --- |
| `epic-runtime-integrity-fail-safes.md` | DB integrity verdict, safe mode, in-flight write-operation tracking | this epic reconciles job/request/attempt rows, never file or page integrity |
| `epic-multi-instance-reconciliation.md` | cross-instance boot semantics | this epic's sweeps are owner-scoped (`owner_slug`); rows left by retired or renamed instances are tracked in [TASK-fail-in-flight-rows-left-by-retired-or-renamed-instances.md](../tickets/TASK-fail-in-flight-rows-left-by-retired-or-renamed-instances.md) |
| `epic-harness-integration.md` | harness queue recovery | keeps its own instance-scoped recovery, deliberately not registered in the registry; a recovery rejection is caught and logged ([TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md](../tickets/TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md)) |
| `epic-middleware-request-lifecycle.md` | the `request_results` store | ticket [TASK-async-request-results-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-async-request-results-interrupted-by-restart-fail-at-boot.md) adds its boot sweep |
| `epic-image-video-scenario-studio.md`, `epic-video-generation.md` | IVSS fragments, video jobs | fragments carry a durable ComfyUI prompt id and adopt a provider-finished render at boot ([TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md)); video, matting, builder-run and export-SSE job stores are journaled in `background_jobs` ([TASK-durable-video-matting-builder-and-export-job-stores-survive-.md](../tickets/TASK-durable-video-matting-builder-and-export-job-stores-survive-.md)) |
| `epic-avatar-regeneration-control.md` | emotion-avatar restart reconcile | registered unchanged |
| `epic-local-process-swarm.md` | managed external servers | restart-on-crash is shipped; the survivability ticket's open remainder is pause/resume, an exit-triggered restart and a config re-read |

## Audit corrections

The review note `.tmp/restart-review.md` got these wrong:

- **(a) "external process manager has no restart-on-crash"** — refuted: `supervise.ts` restarts after consecutive probe misses with jittered backoff and a restart budget, and an intentional stop is never restarted (`lifecycle.ts` stops the probe loop before killing).
- **(b) "migration 107"** — migrations were compacted, fragments live in `src/db/migrations/009_ivss.ts`.
- **(c) "no boot pump for deferred video jobs"** — moot at the time (deferred video jobs existed only in an in-memory Map); the stores were made durable afterwards: parked deferred video jobs are now journaled in `background_jobs` and resumed at boot ([TASK-durable-video-matting-builder-and-export-job-stores-survive-.md](../tickets/TASK-durable-video-matting-builder-and-export-job-stores-survive-.md)).
- **(d) "async store has no pump of pending rows"** — the store only records status and has no durable re-entry; the missing piece is the terminal sweep.
- **(e) missed by the review:** `generation_attempts` zombies answer every idempotent retry with a permanent 409.

## Independent review

No blocking findings. Residuals: `scenesFailed` reports distinct scene ids rather than affected rows; the `restart_interrupted` token can surface verbatim through progress panels that print a failed request's `error`; `docs/spec/deployment.md` still lists the Postgres topologies D/E as available although the runtime is SQLite-only (pre-existing).

**Follow-up wave review (2026-11-27).** Owner-scoped sweeps ship with a sibling-instance regression and the documented rule; the residuals that remain: rows of a retired or renamed instance are never swept (follow-up ticket [TASK-fail-in-flight-rows-left-by-retired-or-renamed-instances.md](../tickets/TASK-fail-in-flight-rows-left-by-retired-or-renamed-instances.md)); the `restart_interrupted` token can still surface verbatim; `docs/spec/deployment.md` still lists Postgres topologies although the runtime is SQLite-only; IVSS adoption attributes the assets to the scenario owner and is one bounded poll per fragment at boot, so a render still running, unknown or unreachable at boot is failed; the export status poller keeps polling after a 404 for a job that was never journaled or was evicted.

## Linked Tasks

- [TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md](../tickets/TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md)
- [TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md)
- [TASK-async-request-results-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-async-request-results-interrupted-by-restart-fail-at-boot.md)
- [TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md)
- [TASK-durable-video-matting-builder-and-export-job-stores-survive-.md](../tickets/TASK-durable-video-matting-builder-and-export-job-stores-survive-.md)
- [TASK-validate-interrupted-work-against-provider-completion-before.md](../tickets/TASK-validate-interrupted-work-against-provider-completion-before.md)
- [TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md](../tickets/TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md)
- [TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment.md](../tickets/TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment.md)
- [TASK-fail-in-flight-rows-left-by-retired-or-renamed-instances.md](../tickets/TASK-fail-in-flight-rows-left-by-retired-or-renamed-instances.md)

## Related Epics

- `epic-runtime-integrity-fail-safes.md` — DB integrity verdicts and safe mode; this epic never touches file or page integrity
- `epic-multi-instance-reconciliation.md` — cross-instance boot semantics; owner-scoped sweeps are implemented in this epic, and rows of retired or renamed instances are tracked in the follow-up ticket
- `epic-harness-integration.md` — the harness queue keeps its own instance-scoped recovery
- `epic-middleware-request-lifecycle.md` — owns the `request_results` store this epic sweeps
- `epic-image-video-scenario-studio.md` — owns the IVSS fragment pipeline
- `epic-video-generation.md` — owns the video job shape and deferred jobs
- `epic-avatar-regeneration-control.md` — the shipped emotion-avatar sweep registers unchanged
- `epic-local-process-swarm.md` — managed external servers, shipped probe-miss restart
- `epic-database-backup-recovery.md` — backup/restore; restore is restart-required
- `epic-data-integrity-acid.md` — transactional outbox alternative

git issue: 23bc3b5
