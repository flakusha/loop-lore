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

## Resolution (2027-01-01)

All AC re-verified on the current tree (ticket line numbers above are stale; current evidence below).

- Prompt ack: `src/assistant/commands/harness-turn.ts:215` mints `turnId`, `:238` admits the turn, `:247-267` runs it in the background and returns the `harness-turn-started` action payload; `:48-53` (`prepareHarnessStream`) pre-creates the stream buffer so no frame is dropped, and `:85-144` runs the background turn.
- Frames: `src/integrations/harness/turn-sse.ts:32-61,68-81,90-95,103-115` emit chunk/thinking/tool-call/tool-result/turn-started/turn-end; dispatcher streams them through the pre-created buffer.
- Transcript ordering: `src/assistant/commands/harness-turn.test.ts:273-331` proves the ack returns with no rows and no prompt yet, `harness-turn-started` rides first, the assistant row exists when the first `harness-chunk` fires, and `harness-turn-end` closes the buffer; persistence covered by `src/integrations/harness/turn-persistence.ts` and `turn-persistence.test.ts:110-330`.
- Frontend: `src/frontend/alpine/chat-generations.ts:44` wires `wireHarnessStreamFrames`; `:302-314,350-374` handle `harness-turn-started`/`harness-turn-end`; renderer `src/frontend/alpine/chat-harness-stream-frames.ts:26-53`; tests `src/frontend/alpine/chat-generations.test.ts:522-616`.
- Cancel: `cancelGeneration` posts to the turn-cancel route from the tracked `turnId` (`chat-generations.ts:67-75,466-507`); route `src/routes/harness/turn-cancel.ts`; live registry `src/integrations/harness/live-turns.ts`; route tests `src/routes/harness/turn-cancel.test.ts:143-265`; orchestration tests `src/integrations/harness/turn-cancel.test.ts:176-294` (cancelled stop reason, already-finished, forbidden, not-found, 409).