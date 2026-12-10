<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Refine impersonation constraint to location/timeline scope

**Status:** Done
**Status Note:** resolved 2026-12-10 (`wave-next-1210`) — `applyImpersonation` (src/chat/service/participants.ts) scopes the one-holder check to world+location+timeline, and `fetchImpersonatedActorIds` (src/group-chat/turn-selector.ts) now mirrors that scope with an unconditional `timeline_id` filter, so impersonating a character in one timeline no longer suppresses their AI turns in another timeline of the same world+location. Regression: "timeline scope: impersonation in another timeline does not suppress this chat" in src/group-chat/group-chat-coverage.test.ts.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-impersonation

**Summary:**

Current updateImpersonation() in src/chat/service/participants.ts checks only world_id. A character at a specific location should only be impersonated by one user at that location; different timelines or isolated chats should allow the same character to be impersonated by different users. Scope to (world_id, location_id) or (world_id, timeline_id). Private/disconnected chats (no world_id) remain exempt.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated
