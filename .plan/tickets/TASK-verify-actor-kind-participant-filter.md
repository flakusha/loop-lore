<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Verify actor-kind participant filter

**Status:** Done
**Status Note (2026-11-29):** Verified against live dev tip `d43023a2` — the filter was already shipped, so no implementation was duplicated. Code proof: shared helper `src/frontend/actor-kind.ts:26-39` (`assistant` = `agent_type === "ai"`); new-chat picker selector `src/views/new-chat.html:153-166` wired at `src/frontend/pages/new-chat/selection.ts:233-257`; group panel state/getters `src/frontend/alpine/chat-participants.ts:28-29,39-55` with row fields `src/frontend/alpine/chat-types/participants-state.ts:19-20,28-29,67,83`; `actors.agent_type` carried by `GET /api/v1/chats/:id/participants` at `src/routes/chats/participants.ts:77-81`. Filter-selection tests already existed (`src/frontend/actor-kind.test.ts:23-59`, `src/frontend/alpine/chat-participants.test.ts:326-407`); this lane added the missing emission leg at `src/frontend/alpine/chat-participants.test.ts:410-439` (filtered assistant row → participant POST carrying that actor id). Server-side ownership/authorization untouched.
**Priority:** high
**Effort:** Medium

**Summary:**

Verify and, if absent, implement the participant-picker actor-kind filter named in the multi-assistant/multi-LLM gap ticket.

**Context:** TASK-1-0-0-gap-verify-multi-assistant-and-multi-llm-chat-rows notes the picker filter as an open leg; no dedicated ticket exists for it.

**Acceptance Criteria:**

- [x] Picker exposes actor-kind filtering for assistant/LLM participants.
- [x] Test covers filter selection and that rows emit messages through the selected participant.
- [x] Gap ticket 2f405b6 records the verification result.

**Caveats:** TOCTOU: n/a, UI verification. Security: authorization checks remain server-side. Authorization: participant visibility follows existing chat ownership. Parallelism: isolated UI test. Partial failure: fall back to unfiltered picker. Rollback: revert the filter change. Observability: test report records the path.
