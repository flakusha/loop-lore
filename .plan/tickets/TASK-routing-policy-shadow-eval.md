<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Routing policy shadow evaluation (no behavior change)

**Status:** Not Started
**Priority:** medium
**Epic:** epic-model-rankings-history
**Effort:** Medium
**Summary:** Compute alternative routing orderings in shadow mode and record diffs without changing the dispatched provider.
**Context:** Shadow-eval alternative routing ordering with diff-only recording; dispatched provider unchanged.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Context

Policy changes (cache tie-break, constraints, operational metrics, advisory influence) are risky without a shadow-eval step. External landscape review highlights shadow/canary evaluation as a safe rollout pattern.

Evidence:
- `src/generation/providers/registry.ts:218-239` — current routing decision point.
- `src/integrations/harness/profile-selector.ts:255-344` — harness decision point.
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md` — gap: shadow eval.
- `.tmp/research/model-grading-autorouting-gaps-2026-12-05.md` — promote by replay/shadow before canary.

## Proposed change

- Add shadow-eval mode that computes an alternative ordering/policy result and records diff only.
- Dispatched provider/model remains the baseline decision.
- Emit metadata-only diff record (winner, would-win, reason codes).

## Files likely touched

git issue: e879d71


- `src/generation/providers/registry.ts`
- `src/integrations/harness/profile-selector.ts`
- routing decision record module (from TASK-routing-decision-observability)
- tests

## Acceptance Criteria

- [ ] Shadow mode computes alternative ordering and records diff only.
- [ ] Dispatched provider/model is unchanged in shadow mode.
- [ ] Diff record is metadata-only and bounded.
- [ ] Flag off by default.

## Verification

- Tests proving baseline winner dispatched while diff is recorded.

## Risks / anti-goals

- Risk: extra compute on hot path. Mitigation: default off + bounded sampling [INFERENCE].
- Anti-goal: no auto-promotion.

## Dependencies

- Depends on TASK-routing-decision-observability.

## Default-off / kill-switch / privacy

- [INFERENCE] Flag name: `routing.shadowEval.enabled` default off.
- Kill-switch disables shadow computation.
- Metadata-only.

## Caveats

- [INFERENCE] Sampling rate may be needed for hot paths.

## Do not build

- No automatic cutover, no user-visible A/B without explicit product decision.

## Source

- `.tmp/research/model-grading-gaps-1-2-6-2026-12-05.md`
- `.tmp/research/model-grading-gaps-4-3-5-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md`
