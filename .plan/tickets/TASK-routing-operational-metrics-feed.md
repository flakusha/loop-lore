<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Routing operational metrics feed (rolling, unknown-safe)

**Status:** Not Started
**Priority:** medium
**Epic:** epic-model-rankings-history
**Effort:** Medium
**Summary:** Feed bounded rolling operational metrics (latency/error/429/cached-input rate) into routing candidate metadata, only behind non-default strategy/rule.
**Context:** Bounded rolling latency/error/429/cached-input metrics feed for routing, unknown-safe and opt-in.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Context

Routing currently has static quality/cost/latency inputs and no rolling operational feed. External landscape notes health/latency/error-aware routing as a common pattern.

Evidence:
- `src/generation/routing/router.ts:24-45,146-206` — candidate fields are static (`costPer1kTokens`, `avgLatencyMs`, `quality`).
- `src/generation/providers/registry.ts:218-239` — routing consultation gate.
- `src/integrations/harness/usage-ledger.ts` / telemetry/health subsystems exist but no routing feed.
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md` — gap: operational metrics feed.

## Proposed change

- Add bounded rolling metrics collector (latency/error/429/cached-input rate) per provider/model key.
- Expose as candidate metadata consumed only behind non-default strategy/rule or explicit opt-in.
- Unknown-safe: missing metric remains unknown/null and does not change ordering.
- No content stored.


git issue: 9e5b731

## Files likely touched

- `src/generation/routing/router.ts` (optional metadata use)
- `src/generation/providers/registry.ts` (metadata wiring)
- new `src/generation/routing/operational-metrics.ts` (bounded rolling store)
- telemetry/health read adapters as needed (minimal)
- tests

## Acceptance Criteria

- [ ] Rolling metrics are bounded (window/cap) and keyed by provider/model.
- [ ] Unknown/missing metrics remain unknown-safe (no reorder).
- [ ] Only non-default strategy/rule/explicit opt-in consumes metrics.
- [ ] No prompt/content stored.

## Verification

- Unit tests for rolling window/cap/unknown-safe behavior.
- Routing tests proving default behavior unchanged.

## Risks / anti-goals

- Risk: stale metrics bias routing. Mitigation: bounded window + unknown-safe + opt-in.
- Anti-goal: no global autonomous rerouting daemon.

## Dependencies

- Depends on TASK-routing-decision-observability and existing health/telemetry plumbing.

## Default-off / kill-switch / privacy

- [INFERENCE] Flag name: `routing.operationalMetrics.enabled` default off.
- Kill-switch disables metric consumption.
- No content; numeric aggregates only.

## Caveats

- [INFERENCE] 429 rate source may initially come only from provider error classification where available.

## Do not build

- No always-on ML optimizer, no cross-instance telemetry upload.

## Source

- `.tmp/research/model-grading-gaps-1-2-6-2026-12-05.md`
- `.tmp/research/model-grading-gaps-4-3-5-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md`
