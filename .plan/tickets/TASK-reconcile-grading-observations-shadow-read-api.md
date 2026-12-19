<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Reconcile grading-observations contract as shadow-only read API

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-model-rankings-history.md

**Summary:**

Land/reconcile the P2 grading observation contract as a reusable shadow-only read function/API. No routing influence, no cron, no admin route. Establishes the normalized, privacy-shaped evidence bundle that Gap 1 grading/autoroute work depends on.

**Context:**

Post-finalization planning ticket filed from 2026-12-05 research drafts. No implementation landed in this ticket. Worktree/branch evidence is cited from local 1205 research/finalization notes; dev containment is unproven until finalized.

**Problem / why now:**

Gap 1 needs one normalized, privacy-shaped evidence bundle before any new grading job or autoroute influence. P2 exists only in worktree `model-dispatch-overrides-1205` (`src/models/grading-observations.ts`) and is not on dev; finalization review found it is a projection with no caller/wiring and no autoroute effect. The contract must be landed/reconciled as read-only code, not as routing behavior.

**Evidence (file:line):**

- P2 reference shape: `tree/model-dispatch-overrides-1205/src/models/grading-observations.ts:21-56` (`JoinConfidence`/`ObservationEvidence`/`GradingObservation`), `:78-81` (`confidence()`), `:93-195` (bounded selects), `:197-241` (key maps), `:266-408` (weak/unknown joins, telemetry allowlist), `:442-459` (best-effort exec-log tail).
- Dev sources exist but no normalized join: `src/db/schema-core.ts:1249-1331` (`messages`/`message_reactions`), `src/db/migrations/007_generation_assets.ts:144-180` (`generation_attempts`), `src/db/migrations/001_core.ts:345-364` (`harness_queue_turns`), `src/db/migrations/018_harness_runs_calls.ts:27-90` (`harness_runs`/`harness_calls`), `src/db/migrations/001_core.ts:121-130` (`telemetry_events`), `src/harness/exec-log.ts:28-46,148-176,257-309` (JSONL path/append), `src/harness/exec-recorder.ts:141-175`, `src/harness/types.ts:25-138`.
- No DB writer for `harness_runs/calls` in src (`rg insertInto("harness_runs"/"harness_calls") src` => no matches; 2026-12-05) — DB reads may be empty until T2.
- Privacy posture to mirror: `src/telemetry/service.ts:35-38,78-92` (hash/cap/drop), `src/routes/telemetry-llm-usage.ts:12-18,101-124` (aggregate-only, missing!=zero, no raw ids/payload on wire).

**Proposed change (minimal):**

git issue: cb07445


- After P2 worktree lands, reconcile/keep `src/models/grading-observations.ts` as a pure read function (no writes, no cron, no router import).
- Make contract explicit: versioned `GradingObservation` shape, `join_confidence` enum, `evidence_refs` ids-only, allowlisted metrics only; keep `DB_SCAN_CAP`/`LOG_SCAN_CAP` bounded.
- Resolve exec-log path via existing exec-log path helper (`src/harness/exec-log.ts:148-176`) rather than ad-hoc pathing; tolerate missing file/DB rows.
- Add one narrow read seam only if needed (e.g. `getGradingObservations(db, opts)`), returning observations or aggregate counts; no admin route yet (defer to T5).
- Do not "fix" weak joins by guessing; expose confidence.

**Files likely touched:**

- `src/models/grading-observations.ts` (new/reconciled)
- `src/models/grading-observations.test.ts` (new)
- maybe `src/harness/exec-log.ts` (only if path helper export needed)

**Acceptance Criteria:**

- [ ] Function returns observations from available sources with no writes and no prompt/content/thinking/tool args/command/error text fields.
- [ ] Each observation has `join_confidence` in `exact|weak|unknown` and `evidence_refs` containing only real ids.
- [ ] Missing metrics are `null`/absent, never `0`/fabricated; bad JSONL lines are skipped.
- [ ] Bounded scan limits are enforced (tests with >cap rows/log lines).
- [ ] No imports from router/profile-selector/dispatch; no behavior change to autoroute.

**Verification:**

- `bun test src/models/grading-observations.test.ts` (new).
- `bun run typecheck:backend` (or targeted project check) if touched.

**Risks / anti-goals:**

- Risk: `harness_runs/calls` DB tables may be empty (no writer) so DB join evidence is sparse; contract must surface this as unknown/absent, not failure.
- Risk: telemetry join is heuristic (chat/provider/model) — keep weak/unknown.
- Anti-goal: no routing/selector consumption, no admin export, no new table, no content capture.

**Dependencies:**

- Depends on finalization/reconcile of `model-dispatch-overrides-1205` (P2 reference shape; do not fork a second contract).
- Blocks `TASK-shadow-grading-runs-model-characteristics-schema.md` and `TASK-shadow-post-hoc-grading-session-observations.md`.

**Default-off / kill-switch / privacy:**

No runtime job; function is inert until called. No raw content; allowlisted fields only. P1 grading kill-switch governs any future caller that becomes a cron/job.

**Caveats:** TOCTOU: observations are point-in-time reads; no writes. Security: allowlisted structural/numeric fields only; no prompt/content/thinking/tool args/commands/errors/paths/git/pid/agent identity. Authorization: any future route must be admin-gated (T5). Parallelism: read-only. Partial failure: missing sources degrade to unknown/absent. Rollback: delete module/caller. Stale state: bounded scans cap history; freshness is caller-defined. Data races: none (read-only). Idempotency: same inputs => same projection. Observability: no new runtime surface in this ticket.

**Do not build:**

No daemon, no investigation UI, no LLM judge, no prompt snapshot store, no router hook.

**Source / Related:**

- `.tmp/research/ticket-drafts-model-grading-gap1-2026-12-05.md` (T1)
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md`
- `.tmp/research/model-grading-worktree-finalization-review-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-promotions-2026-12-05.md`
