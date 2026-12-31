<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness turn async streaming

**Type:** TASK
**Status:** Done
**Priority:** P0
**Effort:** Large
**Tags:** harness, streaming, chat, frontend
**Caveats:** SSE frame loss when no live buffer, blocking POST timeout, transcript ordering, cancel semantics

**Summary:** Dispatch `/harness` turns asynchronously and stream harness frames to the chat SSE client with cancel support.

**Context:** `/harness` runs the turn inside the chat POST with `timeoutMs: 600_000` (`src/assistant/commands/harness-turn.ts:28`), harness frames (`harness-chunk`/`harness-thinking`/`harness-tool-call`/`harness-tool-result`/`harness-turn-end`, `src/integrations/harness/turn-sse.ts:31-80`) are dropped when no live buffer exists (`turn-sse.ts:88-91`), and the chat SSE client listens only to `stream-update`/`tool_call`/`pending_message:changed`/`stream-done`/`stream-error` (`src/frontend/alpine/chat-generations.ts:70-135`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Dispatch returns promptly with a turn id/ack instead of running the turn inside the chat POST.
- [ ] Harness frames reach the chat stream instead of being dropped when no live buffer exists.
- [ ] Frontend chat stream listens for and renders harness frames.
- [ ] Cancel/stop is available for an in-flight harness turn.
- [ ] Transcript rows still land before stream completion.
- [ ] Targeted tests cover dispatch ack, frame delivery, cancel, and transcript ordering.

## Evidence

git issue: e12c29f


- `src/assistant/commands/harness-turn.ts:28`
- `src/integrations/harness/turn-sse.ts:31-80,88-91`
- `src/frontend/alpine/chat-generations.ts:70-135`

## Resolution (2027-01-01)

All AC are met on the current tree (AC diff against the ticket checklist, not surface presence alone).

- Prompt ack: admission is synchronous (`admitHarnessTurn`, `src/assistant/commands/harness-turn.ts:238`), then the turn runs in the background (`runHarnessTurnInBackground`, `:85`, fired at `:248`) and the command returns promptly with the turn id (`assistant.harness.started`, `:264`). No turn runs inside the chat POST.
- Frame delivery: `prepareHarnessStream` (`:48-53`, called `:247`) guarantees a live chat stream buffer before dispatch, closing the no-buffer drop on the production path; frames are built in `src/integrations/harness/turn-sse.ts:32-95` and pushed via `pushHarnessFrame` (`:103-115`).
- Frontend rendering: `wireHarnessStreamFrames` (`src/frontend/alpine/chat-harness-stream-frames.ts:25`) handles `harness-chunk`/`harness-thinking`/`harness-tool-call`/`harness-tool-result`; `src/frontend/alpine/chat-generations.ts:302-374` wires the listeners and treats `harness-turn-end` as terminal.
- Cancel: `POST /api/v1/harness/turns/:turnId/cancel` (`src/routes/harness/turn-cancel.ts`), called from the chat Stop path with the tracked turn id (`src/frontend/alpine/chat-generations.ts:67-74,483-507`); covered by `src/routes/harness/turn-cancel.test.ts` and `src/integrations/harness/turn-cancel.test.ts`.
- Transcript ordering: dispatch persists rows through `sink.onTurnResolved` (`src/integrations/harness/dispatch.ts:775`) and the background runner signals stream done only in its `finally` after dispatch settles (`src/assistant/commands/harness-turn.ts:85-140`), so rows land before stream completion.