<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harden grading join keys for harness/chat dispatch correlation

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-model-rankings-history.md

**Summary:**

Add minimal join-key hardening so grading observations can correlate harness dispatch records with chat/queue/message context exactly when safe. Keep additive, nullable, and best-effort.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

Gap 1 analysis requires exactness where safe, but current records do not share one dispatch identity: exec-log record has `turnId/profile/tier/model/acpSessionId/instanceId` but no chat/actor; harness_runs/calls schema lacks profile/chat/actor/acp_session_id; queue has `turn_key/profile/chat_id/actor_id/requested_model/result_message_id` but no selected model/tier/run id; harness_runs/calls tables have no writer in src. Weak joins force `unknown`/`weak` evidence and block confident post-hoc grading.

**Evidence (file:line):**

- Exec log/record: `src/harness/exec-recorder.ts:22-62,141-175`; `src/harness/types.ts:25-68`.
- Dispatch writes exec log only: `src/integrations/harness/dispatch.ts:183-244` (run carries `turnId`, `task`, but no chat/actor/profile in DB row; exec record gets profile/tier/model/acpSessionId later).
- Queue carries chat/actor/turn_key/profile/requested_model/result_message_id: `src/integrations/harness/queue-store.ts:34-59`; `src/integrations/harness/queue.ts:254-273` passes them to dispatch and stores `resultMessageId`.
- Missing DB writer: no `insertInto("harness_runs"/"harness_calls")` under `src/` (verified 2026-12-05).
- P2 marks weak/unknown because of these gaps: `tree/model-dispatch-overrides-1205/src/models/grading-observations.ts:266-377,385-439`.


git issue: 6e039ea

**Proposed change (minimal):**

- Add one small DB writer for harness run/call rows mirroring the exec-log record (same fields + `profile`/`tier`/`acp_session_id`/`chat_id`/`actor_id` only if already available at dispatch boundary) OR, smaller, add only missing columns needed for joins to existing append paths. Prefer append-only writer called from the same point as `appendExecLog` (`src/integrations/harness/dispatch.ts:240-244`) with best-effort/no-throw behavior.
- Minimum column set if migrating: `harness_runs.profile text`, `harness_runs.acp_session_id text`, `harness_runs.chat_id text`, `harness_runs.actor_id text`; same for calls only where meaningful. Do **not** add prompt/content/command text duplication.
- Propagate `selected_model`/`selected_tier`/`run_id` only if naturally available on queue completion; otherwise leave null and keep weak.
- Migration: next slot after `024_account_email_verification.ts` (allocate at claim time), additive columns only.

**Files likely touched:**

- `src/db/migrations/025_harness_grading_join_keys.ts` (or next free slot at implementation)
- generated schema/types artifacts per db sync rules
- `src/integrations/harness/dispatch.ts`
- maybe `src/integrations/harness/run-record.ts` (new small writer) or `src/harness/exec-recorder.ts` (type extension only)
- `src/integrations/harness/queue-store.ts`/`queue.ts` only if selected run/model is recorded
- targeted dispatch/queue-store/writer tests

**Acceptance Criteria:**

- [ ] New columns nullable/additive; migration up/down clean; existing rows unaffected.
- [ ] Dispatch writes a DB run row with real `turn_id/profile/model/chat_id/actor_id/acp_session_id` when available; no throw on DB write failure (best-effort like exec log).
- [ ] No prompt/content/command/error free text added beyond existing columns; no new sensitive columns.
- [ ] P2 projection can join harness run -> queue turn/message by `turn_key`/ids with higher confidence when data present.

**Verification:**

- `bun test src/db/migrations.test.ts src/db/migration-roundtrip.test.ts` (or project migration tests touching new migration).
- Targeted dispatch/queue-store tests covering row write and null-safe behavior.
- `bun run db:sync-types && bun run db:sync-manifest && bun run schemas:check` when migration lands.

**Risks / anti-goals:**

- Risk: schema/migration churn in shared DB; keep additive and nullable.
- Risk: dual-write (JSONL + DB) can drift; treat JSONL as existing record, DB as queryable mirror, both best-effort.
- Anti-goal: no giant "dispatch_observation" table, no backfill of historical rows, no prompt persistence, no cross-instance global identity system.

**Dependencies:**

- After `TASK-reconcile-grading-observations-shadow-read-api.md` contract is agreed.
- Before `TASK-shadow-post-hoc-grading-session-observations.md` if strong harness joins are required.

**Default-off / kill-switch / privacy:**

No new cron; writer is bounded to existing dispatch path. Do not store raw prompt/command/error/user identity beyond existing ids.

**Caveats:** TOCTOU: best-effort dual-write means DB row may lag/miss relative to JSONL; readers must tolerate absence. Security: no prompt/content/command/error text; ids only. Authorization: n/a (internal writer). Parallelism: append-only/best-effort; no lock. Partial failure: DB write failure must not fail dispatch. Rollback: columns nullable/additive; writer removable. Stale state: no backfill. Data races: independent per-run write. Idempotency: run id/turn key keyed. Observability: reuse existing dispatch logging.

**Do not build:**

No event bus, no full tracing platform, no mandatory synchronous DB write in hot path.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap1-2026-12-05.md` (T2)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md`
- `.tmp/research/dispatch-autorouting-model-provider-surface-2026-12-04.md`
