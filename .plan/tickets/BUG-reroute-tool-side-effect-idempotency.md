<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Reroute tool side-effect idempotency

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-harness-integration

**Summary:** Guarantee a post-emission provider failure cannot start a second side-effecting provider.
**Context:** Failover after emission and explicit re-enqueue can replay tool side effects.
**Acceptance Criteria:** See ## Acceptance Criteria below.
**Caveats:** Operator decides which tool side effects may replay; no queue semantics change.

## Context

`src/integrations/harness/call-with-failover.ts:45-54` marks emission boundaries;
`src/integrations/harness/queue.ts:29-34,315-318` defines terminal failure and explicit
re-enqueue. A failover after emission can start a second provider with the same tool effects,
and re-enqueue carries no dedupe key.

Evidence: `.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 9;
`.tmp/research/autorouting-free-models-cross-harness-1205.md` §2 A18 (implemented != shipped).

## Acceptance Criteria

- [ ] Post-emission failure never starts a second provider.
- [ ] Re-enqueue carries a dedupe key.
- [ ] Exact shortlist AC: post-emission failure never starts a second provider; re-enqueue carries a dedupe key.

## Files likely touched

- `src/integrations/harness/call-with-failover.ts`
- `src/integrations/harness/queue.ts`
- targeted tests for emission boundary and dedupe key

## Verification

- Focused tests for post-emission failure and explicit re-enqueue.
- `bun run typecheck:backend`.

## Dependencies

- Operator decision (synthesis §4 item 9): which tool side effects may replay.

## Caveats

- Not gated by synthesis §5; may start before the replay policy is finalized.
- `[INFERENCE]`: no cross-layer correlation id exists today.

## Do not build

- No global mutation lock, no idempotency-key schema migration, no change to terminal queue failures.

## Source

- `.tmp/research/autorouting-grading-remaining-questions-1205.md` §4 item 9
- `.tmp/research/autorouting-free-models-cross-harness-1205.md` §2 A18
**Resolution:** Already fixed on dev by landings a45d00bcb, 42953c4af, b5a6eabf1.
