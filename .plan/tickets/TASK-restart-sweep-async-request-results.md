<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Boot sweep for stranded async `request_results` rows

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-runtime-integrity-fail-safes
**Tags:** restart-recovery, async-store, boot, reliability

**Summary:** Add a boot-time sweep that marks `request_results` rows stuck in `pending` / `in_progress` as `failed` (`restart_interrupted`), so a crash never leaves clients polling forever.

**Context:** `src/async/store.ts` has no sweep function at all: the app-wide store is created at boot (`elysia-app.ts` via `store-registry.ts`) and the only writer that ever revisits old rows is the cron offload pass (`cron/jobs.ts:89-93`). A process that dies mid-request leaves `pending` / `in_progress` rows (status column is plain `TEXT`, no `CHECK`; values are TS-only in `store.ts:28`). The status route (`src/routes/requests/status.ts:54`) echoes whatever is stored with HTTP 200, so a stranded row polls as `pending` forever.

This is safe to sweep unconditionally (ground-truth F1/F2): the deferral's resume path reads the in-memory `VideoJob` map only, never the DB row, so failing dead rows cannot strand anything that would otherwise resume. Idempotency rows with `completed_at = NULL` fall through to `markInFlight` and proceed; `failed` rows (with `completed_at` set) replay verbatim like successes. Precedent: `reconcileInterruptedJobs` (`src/characters/services/emotion-avatar-service/restart-reconcile.ts:45`), wired in `src/server/start.ts:255`.

**Acceptance Criteria:**

- [ ] New `reconcileInterruptedRequests(database)` (or equivalent) in `src/async/`: one `UPDATE request_results SET status = 'failed', error = 'restart_interrupted', completed_at = now WHERE status IN ('pending', 'in_progress')`, returning the swept count. No migration (columns exist).
- [ ] Wired into `src/server/start.ts` next to `reconcileInterruptedJobs`, before traffic is served; count reported on the same boot-recovery log line convention.
- [ ] `src/server/start.test.ts` stub updated if the new import would otherwise load the real module (see ground-truth F6: unmocked imports load for real in the boot test).
- [ ] Unit test on a file-backed SQLite DB: seed `pending` + `in_progress` + `complete` rows, run the sweep, assert only the first two flip to `failed` and the status route then returns `failed` for them.

**Related:**

- `src/async/store.ts`
- `src/server/start.ts`
- `src/characters/services/emotion-avatar-service/restart-reconcile.ts`
- `TASK-emotion-avatar-job-restart-reconciliation.md`

git issue: c03b489

- `epic-runtime-integrity-fail-safes.md`

**Caveats:** Async-store writes are fire-and-forget via a background queue — order the sweep before the store starts accepting writes so a boot-time sweep cannot race a fresh `track()`. There is no owner/instance column on `request_results`, so on a shared-DB multi-instance topology this sweep could fail another live instance's rows; single-instance SQLite is the supported topology (see `docs/spec/deployment.md` hard rule), but note the scope limit. `failed` rows replay verbatim through the idempotency table backend — accepted, matches the emotion-avatar precedent.
