<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Preserve task class and review tier in harness reroute

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-harness-integration

**Summary:** Preserve a declared review/planning task class through harness reroutes.
**Context:** `review` is in the good-tier task types but production dispatch hard-codes `taskType:"harness"`.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Open operator decisions on prognosis declaration and grade authority order.

## Context

`src/integrations/harness/profile-selector.ts:86-87` includes `review` in
`GOOD_TIER_TASK_TYPES`, but `src/integrations/harness/dispatch.ts:58,237` hard-codes
`taskType:"harness"`, so the review preference is unreachable. Selection windows are at
`profile-selector.ts:267-288`; free-model rules at `budget-prognosis.ts:131-157`.
Scoped boundary: this ticket owns the dispatch class and its exec-log field;
`TASK-free-model-review-grading-policy` owns grading rows and the free-source flag.

Evidence: `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 7, §5;
`.tmp/research/autorouting-free-models-cross-harness-1205.md` §6 Q7.

## Acceptance Criteria

- [ ] A declared review/planning class selects the good pool.
- [ ] Absent class keeps today's behavior.
- [ ] Exec log carries the class.
- [ ] Free review/grading off by default with a sample/confidence floor.
- [ ] Exact shortlist AC: declared review/planning class selects the good pool; absent class keeps today's behavior; exec log carries the class; free review/grading off by default with a sample/confidence floor.

## Files likely touched

- `src/integrations/harness/dispatch.ts`
- `src/integrations/harness/profile-selector.ts`
- `src/integrations/harness/queue.ts`
- exec-log shape + targeted tests

## Verification

- Focused tests for declared/absent class and exec-log field.
- `bun run typecheck:backend`.

## Dependencies

- Operator decision (synthesis §5, prognosis declaration): who supplies `complexity`/`urgency` and at which trust boundary.
- Operator decision (synthesis §5, grade authority order): precedence and disagreement thresholds across benchmark/observed/shadow windows.

## Caveats

- Blocked until both decisions are answered.
- No assumption that free models may serve review/grading.

## Do not build

- No new task-type taxonomy, no LLM classifier on the hot path, no grading-row changes.

## Source

- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 7, §5
- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §6 Q7

## Operator decision (2026-12-05)

- A4: a declared class arrives through the typed caller field; message classification is deferred. `// TODO(operator, 2026-12-05): implement message classification; typed caller field is authoritative for class now.`
- A5: keep current grade precedence. `// TODO(operator, 2026-12-05): tune grade precedence, disagreement threshold and window alignment after measurement.`
- A8: free review/grading is default off with a sample/confidence floor.
