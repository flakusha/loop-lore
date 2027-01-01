<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Structured limit-hit reroute event

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-harness-integration

**Summary:** Emit one typed, metadata-only limit-hit event across retry and quota-denial paths.
**Context:** The same limit event has five vocabularies and no join key or shared per-turn budget.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Default-off emission; no prompt text; operator decides admin-visible fields.

## Context

Five vocabularies describe the same event: retryable HTTP error
(`src/generation/providers/anthropic/http.ts:110-137`), breaker failure plus string error
(`src/integrations/harness/call-with-failover.ts:93-150`), silent quota skip
(`profile-selector.ts:330-333`), quality error (`grading-shadow.ts:288-293`) and anonymous
failure count (`telemetry-llm-usage.ts:42-60`). No shared per-turn budget or structured
`limit_hit` event exists. Grading-lane quota-skip visibility (#8) is folded into this AC;
it is not a separate ticket.

Evidence: `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 6;
`.tmp/research/autorouting-free-models-cross-harness-1205.md` §2 A12/A14.

## Acceptance Criteria

- [ ] Typed reason (429/quota/rpm/token cap) with provider, model, task, turn and reset.
- [ ] Emission is default off.
- [ ] No prompt text in the event.
- [ ] Quota/rpm/token denials appear in skip reasons.
- [ ] Exact shortlist AC: typed reason with provider/model/task/turn/reset; default-off emission; no prompt text; quota/rpm/token denials appear in skip reasons.

## Files likely touched

- `src/integrations/harness/call-with-failover.ts`
- `src/integrations/harness/profile-selector.ts`
- `src/integrations/harness/usage-ledger.ts`
- metadata-only sink + targeted tests

## Verification

- Focused tests for each reason code and redaction of prompt text.
- `bun run typecheck:backend`.

## Dependencies

- Operator decision (synthesis §4 item 6): which fields are admin-visible, including quota skips and remaining budget.

## Caveats

- Not gated by synthesis §5; may start before the admin-visibility decision is finalized.
- `[INFERENCE]`: no cross-layer correlation id exists today.

## Do not build

- No prompt/content capture, no full tracing platform, no retry-policy change.

## Source

- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §2, §4 item 6
- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §2 A12/A14
