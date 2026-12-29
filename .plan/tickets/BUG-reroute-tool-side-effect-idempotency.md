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

- [x] Post-emission failure never starts a second provider.
- [x] Re-enqueue carries a dedupe key.
- [x] Exact shortlist AC: post-emission failure never starts a second provider; re-enqueue carries a dedupe key.

## Resolution (2026-12-30 re-verification)

Already fixed on dev by landings a45d00bcb, 42953c4af, b5a6eabf1. Verified against current source (actual failover file is under `src/generation/providers/`, not `src/integrations/harness/`):

- `src/generation/providers/call-with-failover.ts:76-84` tracks emitted chunks; `:252-256` logs and rethrows instead of trying a fallback.
- Test `src/generation/providers/call-with-failover.test.ts:80-104` ("a provider that emitted a chunk is not failed over", fallback calls empty) plus budget variant `:402-423`.
- Re-enqueue dedupe key: `HarnessQueueTurnSpec.turnKey` (`src/integrations/harness/queue.ts:181-182`) persisted as `turn_key` (`src/integrations/harness/queue-store.ts:116`), enforced by partial unique index `idx_harness_queue_turns_live_turn_key` (`src/db/migrations/029_harness_queue_live_turn_key.ts:15-17`) mapping collisions to `duplicate_turn_key` (`queue-store.ts:127-135`).
- Test `src/integrations/harness/queue-store.test.ts:164-188` refuses a second LIVE enqueue and allows re-enqueue after terminal state.
- Targeted lane verification: `bun test src/generation/providers/call-with-failover.test.ts src/integrations/harness/queue-store.test.ts` passed (part of 124 pass / 58 skip / 0 fail across 8 files).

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
