<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Restart Recovery — Post-Crash Reconciliation of In-Flight Work

**Status:** In Progress
**Status Note:** implemented on branch `restart-recovery` (`e8f1f8863`, `20f98822b`; plan `12c9dbe20`), not landed; follow-up tickets open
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
| `scenario_fragments` | DB | `queued`, `running` | swept -> `failed`, scene -> `failed` (this epic) | [TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md) |
| `mesh_outbox`, `mesh_reservations` | DB | `pending`, `reserved` | none needed — time-based cron drain and lease expiry are crash-safe | — |
| video jobs, matting jobs, builder runs, export-SSE jobs | in-memory only | — | nothing to reconcile; state is lost on restart | [TASK-durable-video-matting-builder-and-export-job-stores-survive-.md](../tickets/TASK-durable-video-matting-builder-and-export-job-stores-survive-.md) |
| managed external servers | — | — | probe-miss restart with backoff and a restart budget (shipped in `src/services/server-external-manager/supervise.ts`) | [TASK-external-process-survivability-pause-and-restart-on-crash.md](../tickets/TASK-external-process-survivability-pause-and-restart-on-crash.md) |

## Goals

1. One boot-time registry `src/server/restart-recovery.ts` every boot sweep registers with.
2. Every durable in-flight store reaches a terminal state before the traffic gate opens.
3. Interrupted work becomes retryable wherever a durable re-entry point exists.
4. One structured summary log line carrying every reconciler's counts.

## Design

Contract `RestartReconciler { id, run(context) -> Promise<ReconcileCounts> }`. Reconcilers run sequentially and are awaited; a rejection propagates — boot must not continue on a dead store. The registry runs in `src/server/start.ts` after migrations and before seeding/serve. Sweeps are terminal, never resumed: no provider job id is durable for emotion-avatar or IVSS, and the request store holds no job descriptor. Sweeps are global — they assume one writer per database; the harness queue is the instance-scoped exception. That assumption holds for every configuration the runtime boots as a single-writer database: the runtime is always SQLite and a declared multi-instance setup is rejected. It is not enforced for processes that pin one `LOOP_LORE_DB_PATH` (warn-only), which is why owner scoping (ticket 8) gates shared-database support.

## Non-goals

- Provider-side validation or adoption of finished work ([TASK-validate-interrupted-work-against-provider-completion-before.md](../tickets/TASK-validate-interrupted-work-against-provider-completion-before.md))
- Durable persistence of the in-memory job stores ([TASK-durable-video-matting-builder-and-export-job-stores-survive-.md](../tickets/TASK-durable-video-matting-builder-and-export-job-stores-survive-.md))
- Instance-scoped sweeps for multi-instance topologies ([TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment.md](../tickets/TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment.md))
- Database integrity and safe mode (`epic-runtime-integrity-fail-safes.md`)
- Backup/restore (`epic-database-backup-recovery.md`)
- Transactional outbox (`epic-data-integrity-acid.md`)

## Scope boundaries

| Epic | Owns | Relationship |
| --- | --- | --- |
| `epic-runtime-integrity-fail-safes.md` | DB integrity verdict, safe mode, in-flight write-operation tracking | this epic reconciles job/request/attempt rows, never file or page integrity |
| `epic-multi-instance-reconciliation.md` | cross-instance boot semantics | this epic's sweeps assume one writer; ticket [TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment.md](../tickets/TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment.md) hands over owner scoping |
| `epic-harness-integration.md` | harness queue recovery | deliberately not registered in the registry; ticket [TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md](../tickets/TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md) |
| `epic-middleware-request-lifecycle.md` | the `request_results` store | ticket [TASK-async-request-results-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-async-request-results-interrupted-by-restart-fail-at-boot.md) adds its boot sweep |
| `epic-image-video-scenario-studio.md`, `epic-video-generation.md` | IVSS fragments, video jobs | tickets [TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md) and [TASK-durable-video-matting-builder-and-export-job-stores-survive-.md](../tickets/TASK-durable-video-matting-builder-and-export-job-stores-survive-.md) |
| `epic-avatar-regeneration-control.md` | emotion-avatar restart reconcile | registered unchanged |
| `epic-local-process-swarm.md` | managed external servers | restart-on-crash is shipped; the survivability ticket's open remainder is pause/resume, an exit-triggered restart and a config re-read |

## Audit corrections

The review note `.tmp/restart-review.md` got these wrong:

- **(a) "external process manager has no restart-on-crash"** — refuted: `supervise.ts` restarts after consecutive probe misses with jittered backoff and a restart budget, and an intentional stop is never restarted (`lifecycle.ts` stops the probe loop before killing).
- **(b) "migration 107"** — migrations were compacted, fragments live in `src/db/migrations/009_ivss.ts`.
- **(c) "no boot pump for deferred video jobs"** — moot, deferred video jobs exist only in an in-memory Map.
- **(d) "async store has no pump of pending rows"** — the store only records status and has no durable re-entry; the missing piece is the terminal sweep.
- **(e) missed by the review:** `generation_attempts` zombies answer every idempotent retry with a permanent 409.

## Independent review

No blocking findings. Residuals: `scenesFailed` reports distinct scene ids rather than affected rows; the `restart_interrupted` token can surface verbatim through progress panels that print a failed request's `error`; `docs/spec/deployment.md` still lists the Postgres topologies D/E as available although the runtime is SQLite-only (pre-existing).

## Linked Tasks

- [TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md](../tickets/TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md)
- [TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-generation-attempts-interrupted-by-restart-fail-at-boot.md)
- [TASK-async-request-results-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-async-request-results-interrupted-by-restart-fail-at-boot.md)
- [TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md](../tickets/TASK-ivss-scenario-fragments-interrupted-by-restart-fail-at-boot.md)
- [TASK-durable-video-matting-builder-and-export-job-stores-survive-.md](../tickets/TASK-durable-video-matting-builder-and-export-job-stores-survive-.md)
- [TASK-validate-interrupted-work-against-provider-completion-before.md](../tickets/TASK-validate-interrupted-work-against-provider-completion-before.md)
- [TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md](../tickets/TASK-harness-queue-boot-recovery-reports-failure-instead-of-unobs.md)
- [TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment.md](../tickets/TASK-instance-scoped-restart-sweeps-for-multi-instance-deployment.md)

## Related Epics

- `epic-runtime-integrity-fail-safes.md` — DB integrity verdicts and safe mode; this epic never touches file or page integrity
- `epic-multi-instance-reconciliation.md` — cross-instance boot semantics; owner-scoping handover
- `epic-harness-integration.md` — the harness queue keeps its own instance-scoped recovery
- `epic-middleware-request-lifecycle.md` — owns the `request_results` store this epic sweeps
- `epic-image-video-scenario-studio.md` — owns the IVSS fragment pipeline
- `epic-video-generation.md` — owns the video job shape and deferred jobs
- `epic-avatar-regeneration-control.md` — the shipped emotion-avatar sweep registers unchanged
- `epic-local-process-swarm.md` — managed external servers, shipped probe-miss restart
- `epic-database-backup-recovery.md` — backup/restore; restore is restart-required
- `epic-data-integrity-acid.md` — transactional outbox alternative

git issue: 23bc3b5
