<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Routing decision observability (metadata-only)

**Status:** Not Started
**Priority:** high
**Epic:** epic-model-rankings-history
**Effort:** Medium
**Summary:** Record metadata-only routing decisions for generation failover and harness profile selection so autoroute behavior is explainable and testable.
**Context:** Metadata-only routing decision records for buildFailoverList and ProfileSelector walk/runTurn.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Context

Autoroute decisions are currently hard to explain after the fact: `buildFailoverList` and harness `ProfileSelector.walk/runTurn` make deterministic choices, but no stable decision record captures why a candidate won/lost. External landscape review shows explainability/decision traces are a common gap.

Evidence:
- `src/generation/providers/registry.ts:176-239` — `buildFailoverList` computes filtered/routed candidates (signal + `routingReorders` gate).
- `src/generation/routing/router.ts:110-225` — routing strategy/score/capability/fallback behavior.
- `src/integrations/harness/profile-selector.ts:255-344` — admission gates (ToS/probe/capability/ledger/breaker/cost/quality) and selection.
- `src/integrations/harness/queue.ts:246-273` / `src/integrations/harness/dispatch.ts:134-170` — role re-check / injection hard gates.
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md` — gap: decision explainability.

## Proposed change

- Add a metadata-only decision record emitted by `buildFailoverList` and `ProfileSelector.walk/runTurn` (or thin wrappers): signal, strategy, candidates considered, scores, filter/skip reasons, winner, and timestamps.
- Store/emit behind a bounded sink (log/telemetry table/read model) with allowlisted fields only.
- No prompt/content/secret/tool args/command/error text.


git issue: b9c9415

## Files likely touched

- `src/generation/providers/registry.ts`
- `src/generation/routing/router.ts` (reason codes/helpers only if needed)
- `src/integrations/harness/profile-selector.ts`
- new `src/generation/routing/decision-record.ts` or `src/models/routing-decision.ts` (pure type/shape)
- targeted tests for both paths

## Acceptance Criteria

- [ ] Decision record includes signal, strategy, candidate list (ids/models/providers), scores, filters/skip reasons, winner.
- [ ] Record is metadata-only; no prompt/content/secret/tool args/commands/errors.
- [ ] Deterministic tests assert reason codes/winner for fixed fixtures.
- [ ] No routing behavior change when observability is enabled.

## Verification

- `bun test` on targeted routing/profile-selector tests.
- `bun run typecheck:backend`.

## Risks / anti-goals

- Risk: noisy/high-cardinality logs. Mitigation: allowlist + bounded fields + sampling toggle [INFERENCE].
- Anti-goal: no prompt capture, no UI required.

## Dependencies

- No deps (can land before influence).

## Default-off / kill-switch / privacy

- [INFERENCE] Flag name: `routing.decisionObservability.enabled` default off.
- Kill-switch: flag off disables emission.
- Metadata-only; no sensitive content.

## Caveats

- [INFERENCE] Storage sink choice (telemetry vs exec-log) should follow existing aggregate/redaction posture.

## Do not build

- No full tracing platform, no prompt/content logging.

## Source

- `.tmp/research/model-grading-gaps-1-2-6-2026-12-05.md`
- `.tmp/research/model-grading-gaps-4-3-5-2026-12-05.md`
- `.tmp/research/model-grading-autorouting-external-landscape-2026-12-05.md`
