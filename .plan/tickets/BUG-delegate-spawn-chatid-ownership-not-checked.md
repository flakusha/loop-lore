<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: Delegated spawn accepts a chat the caller cannot write

**Status:** Done

**Priority:** High

**Effort:** Small

**Epic:** epic-harness-integration

**Caveats:** TOCTOU: ownership may change between check and enqueue (same shape as the existing actor guard), security: authorization at a trust boundary, authorization: chat owner/participant only, parallelism: queue insert is unchanged, partial failure: refuse before enqueue, rollback: revert the guard, stale state: n/a, data races: n/a, idempotency: no row written on refusal, observability: existing not-found result shape

**Summary:**

`handleSpawn` validates actor ownership but enqueues the turn with the caller-supplied `chatId` unchecked, so a principal can aim a harness turn at a chat it cannot otherwise write; persistence and recall then follow that chat.

**Context:**

Verified 2026-12-03 (`.tmp/research/harness-app-integration-2026-12-03-lolo-only.md:23-30`): `src/integrations/loop-lore-facade/ops/delegation.ts:209-211` calls `callerOwnsActor` for the actor, but `:234-245` writes `body.chatId` straight into `insertQueuedTurns` with no chat-owner/participant check. The established access helper is `resolveActorAccess` (`src/routes/actor-access.ts:42`, 200/403/404 contract); the delegation path is the outlier. `callerOwnsActor` already gives the not-found-without-oracle shape to copy.

**Acceptance Criteria:**

- [x] Resolve chat access with the existing actor/chat access helper before `insertQueuedTurns`; refuse with the same `notFoundResult("chat not found")` shape, never an existence oracle.
- [x] Refusals happen before the queue row and `recordExecRun` side effects.
- [x] Unit tests: owner, participant, foreign chat, and unknown chat; assert no queued row on each refusal.
- [ ] `bun run check` green.

## Related Files

git issue: e6b9ee9

- `src/integrations/loop-lore-facade/ops/delegation.ts` (`handleSpawn` guard)
- `src/routes/actor-access.ts` (`resolveActorAccess` precedent), `src/integrations/loop-lore-facade/ops/shared.ts` (`callerOwnsActor`)

## Resolution

Already fixed on dev by landing `078993a4c`.

- `src/integrations/loop-lore-facade/ops/delegation.ts:209-215` — `checkChatAccess(deps.database, body.chatId, userId, userRole)` runs before `insertQueuedTurns` (`:234-246`) and `recordExecRun` (`:248`); denials collapse to `notFoundResult("chat not found")` (no existence oracle).
- `src/integrations/loop-lore-facade/ops/delegation.ts:43` imports the shared `checkChatAccess` helper from `src/chat/service`.
- Tests: `src/integrations/loop-lore-facade/ops/delegation.test.ts` covers participant, foreign-chat, and unknown-chat spawns (owner acceptance covered by the default ALICE chat tests) and asserts no queued row on refusals; targeted run in `.tmp/intercom/FIXED-1230-A-security.md` passed (105 pass / 0 fail across 5 files).
- Residual: the `bun run check` AC was not re-run by this bookkeeping lane (targeted tests only per lane contract).

**Related:** `.tmp/research/harness-app-integration-2026-12-03-lolo-only.md` (§1), `epic-harness-integration.md`