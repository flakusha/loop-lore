<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Free model review grading policy

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history

**Summary:** Define the opt-in policy for grading and review work done by free-source models.
**Context:** Rule 6 permits free only on delay-tolerant turns; grading parity with free models is unmeasured.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Open operator decisions on prognosis declaration and grade authority order.

## Context

`src/integrations/harness/budget-prognosis.ts:154-157` permits free models only on
delay-tolerant turns and keeps `judgment` on the `good` pool (`:131-133`);
`src/models/grading-shadow.ts:208-233` records observed cost; the Tier-6 tie-break is opt-in
(`profile-selector.ts:340-361`). Grades arrive through four unreconciled lanes
(`reaction-grade.ts:13-15`, `scenario-ranking.ts:24-30`, `grading-shadow.ts:221-223`).

Evidence: `.tmp/research/autorouting-free-models-cross-harness-1205.md` §6 Q7;
`.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 7, §5.
Scoped boundary: this ticket owns grading rows and the free-source policy flag;
`TASK-preserve-task-class-and-review-tier-in-harness-reroute` owns dispatch class preservation.

## Acceptance Criteria

- [ ] Free grading/review is default off (free lane §6 Q7).
- [ ] Grading rows tagged with free source.
- [ ] Shadow-first with a sample/confidence floor.
- [ ] Explicit model pins are never overridden.
- [ ] Shortlist item 7 overlap: free review/grading off by default with a sample/confidence floor.

## Files likely touched

- `src/models/grading-shadow.ts`
- `src/integrations/harness/profile-selector.ts`
- grading admin surface
- targeted tests

## Verification

- Focused tests for default-off, row tagging and floor enforcement.
- `bun run typecheck:backend`.

## Dependencies

- Operator decision (synthesis §5, prognosis declaration): who declares `complexity`/`urgency` and at which trust boundary.
- Operator decision (synthesis §5, grade authority order): benchmark vs observed vs shadow precedence, disagreement threshold, and window alignment.

## Caveats

- Blocked until prognosis and grade-authority decisions are answered.
- `[INFERENCE]`: cross-harness grade parity and free-model grading quality were questions, not measurements.

## Do not build

- No new grade source, no general scoring engine, no dispatch-class changes (owned by the task-class ticket).

## Source

- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §6 Q7
- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 7, §5

## Operator decision (2026-12-05)

- A4: complexity/urgency come from the typed caller field; message classification is a low-priority stub. `// TODO(operator, 2026-12-05): implement message classification; typed caller field is authoritative meanwhile.`
- A5: keep current grade precedence. `// TODO(operator, 2026-12-05): tune grade precedence, disagreement threshold and window alignment after measurement.`
- A8: free review/grading is default off with a sample/confidence floor; explicit model pins are never overridden.
