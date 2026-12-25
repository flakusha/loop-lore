<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Routing request constraints (cost/provider allow-deny)

**Status:** Done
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


## Resolution

Implemented in worktree `next-wave-1219d`.

- `src/generation/routing/routing-config.ts:26-36` — `RoutingConstraints` (`maxCostPer1kTokens`, `allowProviders`, `denyProviders`); config schema metadata in `packages/core/src/config/sections/generation/meta.ts:116-128`; generated schema artifacts updated under `schemas/`.
- `src/generation/routing/task-signal.ts:36` — `TaskSignal extends RoutingConstraints`; signal fields override config fields in `src/generation/routing/router.ts:160-171`.
- `src/generation/routing/router.ts:54-61,224-235` — hard filters reject disallowed/denied providers and unknown/non-finite/above-cap cost (`cost_above_max`); `:258-264` — constraint-only exclusion returns empty with `reason: "routing_constraints_excluded_all"` and `skips`; `:332-339` — constraints trigger routing even under default strategy.
- `src/generation/providers/registry.ts:218-250` — consults router when signal or constraints active and sets `ordered = []` on constraint refusal; `:258-269` logs `reason`/`skips`; `:271-288` records decision with `skips` and `outcome: "empty"`.
- `src/generation/routing/decision-record.ts:38-64` — decision record stores `outcome` and `skips`; `:134-135` labels request/config constraint policy sources.
- Tests: `src/generation/routing/router.test.ts:286-395`, `src/generation/providers/registry-branches.test.ts:872-947`.

Verification (lane): `bun test --isolate src/generation/routing/router.test.ts src/generation/providers/registry-branches.test.ts` → 74 pass / 0 fail; `decision-record.test.ts` 4 pass / 0 fail; `bun run schemas:check` exit 0; eslint 0 errors; dprint exit 0.

Residuals:
- Constraint refusal returns an empty candidate list so `callWithFailover` throws the existing "All providers failed" error (`src/generation/providers/call-with-failover.ts:232`) while the explicit reason lives on `RouteResult`, debug log, and decision record (`src/generation/providers/registry.ts:249-268,284-286`).
- Cost cap rejects unknown-cost candidates (fail-closed) — `src/generation/routing/router.ts:231-235`.
- Decision record stores `outcome` + `skips` but no explicit reason field — `src/generation/routing/decision-record.ts:46-67`.
