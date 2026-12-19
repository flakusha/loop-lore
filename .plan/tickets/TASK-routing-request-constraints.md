<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Routing request constraints (cost/provider allow-deny)

**Status:** Not Started
**Priority:** medium
**Epic:** epic-model-rankings-history
**Effort:** Medium
**Summary:** Add optional hard request constraints for routing (`maxCostPer1kTokens`, provider allow/deny) with fail-closed empty-result behavior.
**Context:** Optional hard routing constraints (maxCostPer1kTokens, provider allow/deny) with fail-closed empty result.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Context

Routing currently supports strategy/capability/fallbacks but not explicit operator/request constraints like max cost or provider allow/deny. External landscape notes this as a common control surface.

Evidence:
- `src/generation/routing/router.ts:24-45,110-176` — `RoutingConfig`/candidate filtering currently cost/latency/quality/capability only.
- `src/generation/providers/registry.ts:218-239` — registry consults router only under gated conditions.
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md` — gap: request constraints.

## Proposed change

- Extend routing config/request signal with optional `maxCostPer1kTokens`, `allowProviders`, `denyProviders`.
- Hard-deny when constraints eliminate all candidates (return null/explicit reason; no silent fallback to disallowed candidate).
- Default undefined = unchanged behavior.
- Surface reason in decision observability record.

## Files likely touched

git issue: 00bbc17


- `src/generation/routing/router.ts`
- `src/generation/routing/task-signal.ts` or routing types (if signal-carried)
- `src/generation/providers/registry.ts` (if constraint propagation needed)
- routing tests

## Acceptance Criteria

- [ ] Optional constraints filter candidates deterministically.
- [ ] Empty eligible set fails closed with explicit reason.
- [ ] Default undefined config/signal leaves existing ordering unchanged.
- [ ] Reason surfaced in observability/debug output.

## Verification

- Targeted router/registry unit tests for allow/deny/cost cap and default-unchanged.

## Risks / anti-goals

- Risk: misconfigured constraints block all providers. Mitigation: explicit reason + admin-visible error.
- Anti-goal: no dynamic pricing marketplace logic.

## Dependencies

- Depends on TASK-routing-decision-observability (for reason surfacing).

## Default-off / kill-switch / privacy

- Constraints are opt-in; undefined means disabled.
- No sensitive data; config metadata only.

## Caveats

- [INFERENCE] Constraint source may be config-first before per-request UI.

## Do not build

- No provider billing integration, no autonomous constraint tuning.

## Source

- `.tmp/research/model-grading-gaps-1-2-6-2026-12-05.md`
- `.tmp/research/model-grading-gaps-4-3-5-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md`
