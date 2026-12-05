<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Free-to-paid alias meritocracy gate

**Status:** In Progress
**Priority:** medium
**Effort:** Large
**Epic:** epic-model-rankings-history

**Summary:** Gate any free-to-paid model alias on opt-in, evidence, spend cap and unchanged grade history.
**Context:** No alias registry exists; a retired free id could be repointed to a paid equivalent without review.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Open operator decisions on spend cap, ToS, grade authority, inheritance and evidence.

## Context

Grades key raw `provider|model` (`src/models/reaction-grade.ts:67,80`) and a seven-field tuple
(`src/models/grading-shadow.ts:178-191`); no alias/identity registry exists `[INFERENCE]`.
OpenRouter `:free` fallbacks are billed (https://openrouter.ai/docs/guides/routing/model-variants/free);
Anthropic retirements return 404 with platform-specific dates
(https://platform.claude.com/docs/en/about-claude/model-deprecations). Free lane §6 Q8 proposed
`TASK-free-to-paid-alias-evidence-gate` (vendor URL + observed_at + post-alias cost check,
stale/missing evidence denies, no implicit alias on discovery change); that name is **merged
here**, not filed separately.

Evidence: `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 10, §5;
`.tmp/research/autorouting-free-models-cross-harness-1205.md` §6 Q8.

## Acceptance Criteria

- [ ] No dispatch to an alias without opt-in + cap.
- [ ] Old grade rows unchanged.
- [ ] No fallback to an unlisted paid model.
- [ ] Benchmark/observed disagreement surfaced.
- [ ] 429/quota-labeled attempts excluded from quality grades with regrade producing distinct rows.
- [ ] Exact shortlist AC: no dispatch to an alias without opt-in + cap; old grade rows unchanged; no fallback to an unlisted paid model; benchmark/observed disagreement surfaced; 429/quota-labeled attempts excluded from quality grades with regrade producing distinct rows.
- [ ] Merged Q8 AC: alias requires admin approval with vendor URL + observed_at + post-alias cost check; stale/missing evidence denies; no implicit alias on discovery change.

## Files likely touched

- new alias registry at the model identity seam
- `src/models/reaction-grade.ts`, `src/models/grading-shadow.ts`
- admin approval surface + audit rows
- targeted tests

## Verification

- Focused tests for opt-in/cap, unchanged grade rows, evidence denial and grade exclusion.
- `bun run typecheck:backend`.

## Dependencies

- Operator decisions (synthesis §5): spend cap amount/window; ToS acknowledgement granularity; grade authority order and disagreement threshold; whether a paid alias inherits retired free grade history.
- Operator decision (synthesis §4 item 10): opt-in scope and whether transient limit failures are excluded or downweighted.

## Caveats

- Blocked until every §5 gate above is answered.
- `[INFERENCE]`: no alias registry exists today; vendor retirement behavior is volatile.

## Do not build

- No implicit aliasing on discovery change, no grade-history rewrite, no unlisted paid fallback.

## Source

- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 10, §5
- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §6 Q8

## Operator decision (2026-12-05)

- A1: vendor-advertised free is the truth source. `// TODO(operator, 2026-12-05): distinguish advertised-free-but-consuming-subscription-credits from genuinely free before admitting it.`
- A3: acknowledgement is per model/flavor/version; no implicit alias on discovery change. `// TODO(operator, 2026-12-05): unify acknowledgement only after e2e confirmation.`
- A5: keep current grade precedence. `// TODO(operator, 2026-12-05): tune grade precedence and disagreement thresholds after measurement.`
- A6: shared reroute budget with an operator-entered cap. `// TODO(operator, 2026-12-05): set the manual spend-cap amount/window; 429 covers disable-subagents and wait-until-available.`
- A7: no alias inheritance of retired free grade history. `// TODO(operator, 2026-12-05): merge/migrate free grade history into the nonfree model on promotion; no inheritance now.`
