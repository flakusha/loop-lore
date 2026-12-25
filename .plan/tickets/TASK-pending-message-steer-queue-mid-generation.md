<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Pending message steer queue mid generation

**Status:** Done
**Status Note:** Landed on dev at `57d3a6c9` (2026-12-13 Wave 14, operator-authorized `--force` linear finalize; last pre-landing worktree tip `7e7923add`). Pending-message map, `pending_message:changed` SSE, composer Answer/Edit/Remove banner, migration `043_pending_messages` + boot hydration and page-load re-fetch all shipped. Verified on dev: `src/integrations/harness/pending-message-sse.ts`, `src/routes/chats/pending-message.ts`, `src/db/migrations/043_pending_messages.ts`. No landing decision remains for branch `xg04-inline-answer-1213`.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-generation-flow-control

**Summary:** chatId-keyed pending-message map + SSE control event, reusing shipped cancellation/outbox.
**Context:** XG-04 (2026-12-13 duplicate check); epic-generation-flow-control.
**Acceptance Criteria:** Pending-message map, SSE event, composer controls; "pending message" not "steer".

## Summary

Add a `chatId`-keyed pending-message map, an SSE control event, and composer controls. Reuse the shipped cancellation/outbox path. Name the feature "pending message" throughout, not "steer". This is XG-04 from the 2026-12-13 duplicate check.

## Context

Under epic-generation-flow-control. Reuses the shipped abort acceptance criteria rather than defining a new cancellation path.

## Acceptance Criteria

- [x] `chatId`-keyed pending-message map added for messages queued while generation is in flight.
- [x] SSE control event published for pending-message state changes.
- [x] Shipped cancellation/outbox path reused; no second cancellation mechanism.
- [x] Composer controls for editing/removing a pending message.
- [x] Terminology is "pending message" everywhere, not "steer".

## Open Questions

**Caveats:** none (reuse shipped abort AC). Hazards: concurrency on the pending map requires a shared gate; no authorization-boundary change; idempotent outbox replay; observable via SSE state events.

