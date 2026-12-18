<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness routing skip-reason counters (admin diagnostics)

**Status:** Not Started
**Priority:** medium
**Epic:** epic-model-rankings-history
**Effort:** Small
**Summary:** Add admin diagnostics counters for harness routing skip reasons with no behavior change.
**Context:** Admin diagnostics counters for harness routing skip reasons; no behavior change.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Context

Harness profile selection has explicit skip reasons but no lightweight counter surface for operations. This makes it hard to distinguish ToS blocks, quota, breaker, capability, and health skips.

Evidence:
- `src/integrations/harness/profile-selector.ts:255-344` — skip reasons include `tos_unacknowledged`, `model_not_allowed`, `capability_mismatch`, quota exhaustion, breaker.
- `src/integrations/harness/usage-ledger.ts` and probe/health paths provide underlying states.
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md` — observability gap.

## Proposed change

- Add bounded in-memory or persisted counters for skip reasons: `tos_unacknowledged`, `model_not_allowed`, `quota`, `breaker`, `capability`, `health`.
- Expose via admin diagnostics endpoint/read model (admin-only).
- No behavior change.

## Files likely touched


git issue: c214eb5

- `src/integrations/harness/profile-selector.ts`
- admin harness diagnostics route (`src/routes/harness/*` or existing admin route)
- tests

## Acceptance Criteria

- [ ] Counters increment for the defined skip reasons.
- [ ] Admin-only diagnostics surface exposes counters.
- [ ] No routing/selection behavior change.
- [ ] No prompt/content/secrets exposed.

## Verification

- Targeted selector tests for counter increments; route auth test.

## Risks / anti-goals

- Risk: counter cardinality creep. Mitigation: fixed small enum.
- Anti-goal: no per-user/per-prompt metrics.

## Dependencies

- No deps.

## Default-off / kill-switch / privacy

- [INFERENCE] If gated, `routing.skipReasonCounters.enabled` default on for admin diagnostics only, or off if stored.
- No sensitive data; enum counters only.

## Caveats

- [INFERENCE] In-memory counters reset on restart unless explicitly persisted later.

## Do not build

- No high-cardinality tracing, no prompt logging.

## Source

- `.tmp/research/model-grading-gaps-1-2-6-2026-12-05.md`
- `.tmp/research/model-grading-gaps-4-3-5-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md`
