<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Free-tier truth source with runtime freshness

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-external-harness-acp
**Caveats:** Open operator decisions on spend cap and free definition; no hardcoded ids.

**Summary:** Define a fresh, evidence-backed free-tier truth source so budget rule 6 can admit free models without hardcoded ids or stale guesses.
**Context:** No free tier exists; the price-zero rule cannot see live free models and vendor ids churn.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Context

No `free` field or tier exists (`packages/core/src/config/schema/harness.ts:12-15`,
`src/models/grading-characteristics-catalog.ts:32,46,125,139`,
`src/db/migrations/029_grading_characteristics.ts:37-62`). Free is inferred only from
`costPer1kTokens === 0` in one rule (`src/integrations/harness/budget-prognosis.ts:52,148,154-156`),
called only when `requirement.prognosis` is set (`profile-selector.ts:400-419`). Price truth is
registered-instance-keyed (`src/integrations/harness/model-discovery.ts:321-339`); no production
provider publishes zero cost, so rule 6 cannot currently see even a live-discovered free model.
Vendor ids and endpoints already changed between 2026-11-19 and 2026-12-05
(https://opencode.ai/docs/zen), so a static free-id list rots.

Evidence: `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.1-3.3, §5, §6 Q1;
`.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 1, §5.

## Acceptance Criteria

- [ ] Admin entry shows `{model, flavor, free, source, observed_at, evidence_url}`.
- [ ] Unknown is never treated as free; stale (>TTL) demotes to unknown.
- [ ] `source:"static"` entries never enter free admission.
- [ ] No hardcoded model ids in source or config.
- [ ] Test proves stale and unknown entries do not satisfy budget-prognosis rule 6.
- [ ] Exact shortlist AC: admin row `{model, flavor, free, source, observed_at, evidence_url}`; unknown != free and stale (>TTL) demotes to unknown; `source:"static"` entries never enter free admission.

## Files likely touched

- `src/integrations/harness/budget-prognosis.ts`
- `src/integrations/harness/model-discovery.ts`
- admin harness models view/route
- targeted tests

## Verification

- Focused tests for free admission, staleness and static-source demotion.
- `bun run typecheck:backend`.

## Risks / anti-goals

- Risk: vendor churn makes evidence URLs stale. Mitigation: TTL + observed_at.
- Anti-goal: no vendor scraping, no new tier enum.

## Dependencies

- Operator decision (synthesis §5, spend cap): cap amount/window for free-to-paid alias and reroute, and 429 backoff policy.
- Operator decision (free lane §6 Q1): is "free" a vendor-advertised, per-model, client-restricted property (proposed) or an operator-declared cost override?

## Caveats

- Blocked until the §5 spend-cap and free-definition decisions are answered.
- Volatile: free ids, endpoints, prices and the "require OpenCode" wording; re-check before implementation.

## Do not build

- No hardcoded free-id list, no operator cost override, no direct OpenCode Zen provider (vendor restricts free ids to its client).

## Source

- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §3.1-3.3, §5, §6 Q1
- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 1, §5

## Operator decision (2026-12-05)

- A1: "free" is vendor-advertised; unknown is never free and no hardcoded ids or static source enter free admission. `// TODO(operator, 2026-12-05): distinguish advertised-free-but-consuming-subscription-credits from genuinely free before admitting it; needs a consumption signal.`
- A6: the shared reroute budget is accepted; the spend cap itself remains operator-entered later. `// TODO(operator, 2026-12-05): set the manual spend-cap amount/window for alias and reroute; 429 covers disable-subagents and wait-until-available.`
