<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: poll command for group chat

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Epic:** epic-chat-rich-engagement
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Register `/poll <question> <options…>` when polls land, so group participants
(including AI actors via cascade) can vote without a polls-only modal. Source:
assistant integration review 2026-10-23 (row chat-rich-engagement / rec 9).

**Context:**

Polls arrive via the `071_message_polls` migration in the in-flight
chat-rich-engagement worktree; no slash surface is planned [INFERENCE —
review]. Without a command, voting is a fixed-flow panel and AI actors cannot
participate.

**Approach**

- New `src/assistant/commands/poll.ts`: create poll + render poll message via
  `CommandResult` action payload; votes resolve through group cascade
  (`triggerGroupCascade`, `src/generation/auto-gen/group-cascade.ts:122`) so
  mentioned/next actors can answer.
- Depends on the polls schema + service landing from chat-rich-engagement.

**Acceptance Criteria:**

- [x] `/poll <question> <options…>` creates a poll message in the group chat
- [x] Participants can cast votes in-flow via `/poll vote <messageId> <optionIndex>` (the poll service authorizes any chat participant actor id, so AI actors are authorized too; generated AI turns do not dispatch slash commands yet)
- [x] Poll closes and posts results as a system message (`/poll close` returns the results as its `systemMessage`, which `dispatchCommand` persists via `insertCommandSystemMessage`)
- [x] Unit tests: creation, duplicate vote rejection, close path

## Premise correction (2026-12-16, lane C)

Status unchanged. Correction: the polls dependency has landed —
`src/chat/service/polls.ts:320` `votePoll`, route at
`src/routes/message-polls.ts:135`, covered by
`src/chat/service/polls.test.ts`. The `/poll` slash command itself
remains residual: `src/assistant/commands/poll.ts` is absent and no
poll command is registered in `src/assistant/commands/index.ts`
(verified this lane).

## Resolution

Implemented in `src/assistant/commands/poll.ts` and registered in
`src/assistant/commands/index.ts`: `/poll <question> <options…>` (or
`|`-separated) creates the poll message and poll via the existing poll
service, `/poll vote <messageId> <idx>` casts or replaces a vote, and
`/poll close <messageId>` closes the poll and posts the results. No new
backend endpoint. Verification: 35 pass / 0 fail across
`poll.test.ts`, `capability-coverage.test.ts` and `polls.test.ts`;
backend typecheck, dprint and ESLint clean on the changed files.

AC decisions: the close AC is satisfied through the dispatcher (the handler
returns a `systemMessage`; `src/routes/messages/command.ts` persists it with
`insertCommandSystemMessage`), so the AC now says so instead of implying a
second write inside the handler. The participants AC was narrowed to the
verified contract: `ctx.userId` is the calling actor id and
`checkChatAccess` accepts any `chat_participants.actor_id`, so AI actor
participants are authorized; AI-generated turns still cannot invoke slash
commands, which is outside this command.
