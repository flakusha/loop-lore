<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Exclude impersonated actors from AI turn generation

**Status:** Done
**Status Note:** Impersonated actors are already excluded from AI turn generation and turn-order selection (verified 2026-12-24)
**Priority:** high
**Effort:** Medium
**Epic:** epic-actors
**Caveats:** Verification-only closure citing existing exclusion paths; no code change — timeline scope, muted-actor filtering, and private chats untouched. Validated by reading `src/generation/auto-gen/group-cascade.ts:173-190`, `src/chat/service/turn-order.ts:70-91`, `src/chat/service/turn-order.test.ts:12`.

**Summary:**

When a user impersonates a character in a group chat, the character is added as a chat participant (AI participant) AND the user's participant row gets impersonate_actor_id set. Turn selection in group-cascade.ts:165 only excludes actor_type === 'user', so the impersonated character is still selected for AI generation. Result: both the user plays as the character AND the LLM generates responses for the same character. Fix: exclude the impersonated actor from AI turn selection when a user is impersonating it.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

## Resolution (2026-12-24)

Already implemented; no code change required.

- `src/generation/auto-gen/group-cascade.ts:173-190` — collects `chat_participants.impersonate_actor_id` rows for the chat into `impersonatedActorIds`, then excludes those actor IDs when building `aiParticipantsRaw` (`p.actor_type !== "user" && !impersonatedActorIds.has(p.actor_id)` at :189).
- `src/chat/service/turn-order.ts:70-91` — `resolveGroupTurnOrder()` filters `chat_participants.actor_id not in` the chat's impersonated-actor subquery (:91), so the turn-order indicator never selects a user-driven impersonated actor.
- Covered by `src/chat/service/turn-order.test.ts:12` ("omits impersonated and muted actors from the indicator").

**Resolved:** 2026-12-29 registry-driven close: git issue c2286b1 (registry tip: 2463e1da1 Konstantin Fedotov Auto-closed: appended .md marker marks TASK-EXCLUDE-IMPERSONATED-ACTORS)
