<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: harness turn async streaming

**Type:** TASK
**Status:** In Progress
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