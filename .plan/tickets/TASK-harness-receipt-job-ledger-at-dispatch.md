<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness receipt-style job ledger read at dispatch

**Status:** Done

**Priority:** High

**Effort:** Medium

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: job rows may update between read and prompt assembly — snapshot once per dispatch; security: ledger notes are agent-authored text injected into prompts, keep the existing sanitize path (`sanitizeToolOutput`); authorization: ledger scoped to the calling principal's thread/profile; partial failure: omit the section when the read fails; stale state: rows expire with the run they describe.

**Summary:**

Give harness turns a persistent cross-turn job ledger, read at dispatch like omp's receipt footer (`.omp/receipt.toml`), instead of only the one-shot `<prior-harness-runs>` recall. Agents mutate job state (id/state/note) and read it back next turn.

**Context:**

Audit `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` §1/§3.4: exec log exists (`src/harness/exec-log.ts:appendExecLog:257`), `<prior-harness-runs>` recall exists at dispatch, but no persistent job-ledger object is injected cross-turn; the usage-ledger route (`src/routes/harness/ledger.ts:19-20`) is quota rows only. The DB writer half is already covered by `TASK-harness-db-tables` (In Progress; residual runtime write/read path) and `TASK-harden-grading-join-keys-harness-chat-correlation` — this ticket is only the receipt-carriage half on top of that writer.

**Acceptance Criteria:**

- [x] Job rows (id, state, note, principal scope) written via the `TASK-harness-db-tables` writer path; no second run store. Writer path = `recordHarnessRunAndCall` (dispatch) for inserts plus `updateHarnessRunJobState` (`run-log-db.ts`) for scoped state/note updates over the same `harness_runs` rows; no new table or second store.
- [x] Dispatch reads the caller's open jobs into a bounded, sanitized prompt section (reuse the `<prior-harness-runs>` seam/escaping). Reader swapped to the `harness_runs` DB mirror (migration 040 join keys) on this branch: `createHarnessRunsJobLedgerReader` scoped by `actor_id`/`chat_id` in SQL WHERE, newest first, LIMIT 10; state = `status`, note = `task` (fallback `error`, then `task_type`).
- [x] Job mutation is agent-facing only through the scoped tool/registry path, never another principal's rows (negative test). Mutation rides the registry `job_update` tool (`src/integrations/harness/job-tools.ts`): identity from the execution ctx only (no actor/chat params), SQL WHERE `id`+`actor_id`+`chat_id` in `updateHarnessRunJobState`; foreign actor/chat attempts answer `job_not_found` and leave rows untouched (job-ledger.test.ts).
- [x] Unit tests for scope filter, caps, and fail-open omission; `bun run check` branch-green (finalization-prep 2026-12-13: two full runs, second 52 pass / 9 fail / 1 advisory after patch 69589fdac named the new exports for the coverage-gaps gate; all 9 remaining fails are the dev-identical `src/elysia-app.ts` missing-`startAppScheduler`/`getScheduler`-import cascade already on dev HEAD — branch-caused fails = 0).


git issue: 52506ca

## Related Files

- `src/integrations/harness/dispatch.ts` (`<prior-harness-runs>` recall seam)
- `src/harness/exec-log.ts:257` (`appendExecLog`), `src/routes/harness/ledger.ts`

**Related:** `TASK-harness-db-tables.md`, `TASK-harden-grading-join-keys-harness-chat-correlation.md`, `TASK-harness-read-scope-for-agent-history.md`, `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§3.4)
