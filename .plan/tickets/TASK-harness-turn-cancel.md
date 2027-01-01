<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness turn cancel

**Type:** TASK
**Status:** Not Started
**Priority:** P1
**Effort:** Medium
**Tags:** harness, chat, sse, cancel
**Caveats:** Preserve per-thread/principal cascade checks when introducing cancel; cancel must not orphan harness runs/calls.

**Summary:** Background `/harness` turns cannot be cancelled; the chat Stop path targets generation attempts that harness turns never create.

**Context:** `/harness` dispatches with `prepareHarnessStream` and `void runHarnessTurnInBackground` without a turn handle or abort controller and returns an ack. The chat Stop action only posts `/api/v1/generation/cancel` and tears down local generation state; with no generation attempt the server has nothing to abort. Add a cancel path keyed by turn id with admission/cascade checks, stop the harness backend, keep the transcript row consistent, and emit the existing terminal `harness-turn-end` frame.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Runtime turn-cancel hook keyed by turn id reuses existing abort plumbing (no second cancellation subsystem).
- [ ] Cancel route is gated like admission; authorization and per-thread cascade checks re-run at cancel time, and cancel leaves no orphaned exec-log rows.
- [ ] Frontend stop-button wiring cancels an in-flight harness turn without depending on a generated-chat attempt.
- [ ] Test proves cancel ends the stream with a cancelled stop reason and no orphaned background dispatch; cancel emits the `harness-turn-end` frame.

## Evidence

- `src/assistant/commands/harness-turn.ts:258-279` — background launch admits, returns `harness-turn-started` ack with `turnId`, and has no abort handle.
- `src/frontend/alpine/chat-generations.ts:218-246` — Stop posts only `/api/v1/generation/cancel`.
- `src/frontend/alpine/chat-generations.ts:261-272` — teardown clears `activeAttemptId` and closes the SSE source locally.
- `src/integrations/harness/turn-sse.ts:67-80` — existing `harness-turn-end` terminal frame.