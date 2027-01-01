<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Chat join and discovery ignore chats.visibility

**Status:** Done
**Priority:** Medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

POST /api/v1/chats/:id/join and GET /api/v1/chats/joinable did not consult chats.visibility, so a caller without world access could join a private chat and private chats were listed as joinable.

Landed on dev as 39d018a03 (fix(chat): enforce chat visibility on join and discovery).

- src/routes/chat-membership/join.ts — new checkJoinGate: chat owners/participants may join regardless of visibility; otherwise the caller must have world access AND chats.visibility = 'public', else 403 "This chat is private".
- src/routes/chat-membership/joinable.ts — query restricted to chats.visibility = 'public' and to worlds the caller can access (owner / public world / world_members / admin.chat bypass) as a single SQL sub-select.
- Tests: src/routes/chat-membership/chat-privacy.test.ts (5 cases) plus join.test.ts / joinable.test.ts fixture updates. 36 pass / 0 fail across 5 files.

Status: Done

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

## Resolution

Landed on dev as `39d018a03` (fix(chat): enforce chat visibility on join and discovery).

- `src/routes/chat-membership/join.ts:45-109` — `checkJoinGate` allows owners/participants regardless of visibility; otherwise requires world access (owner/admin, public world, or `world_members`) and rejects non-public chats at `:103-106` ("This chat is private"); invoked before the participant insert at `:143-154`.
- `src/routes/chat-membership/joinable.ts:75` and `:210` — both joinable query paths restrict to `chats.visibility = ChatVisibility.Public`; `:96-100` and `:213` confine to worlds the caller can access (`admin.chat` bypass).
- Tests: `src/routes/chat-membership/chat-privacy.test.ts`, `join.test.ts`, `joinable.test.ts`; 83 pass / 0 fail combined targeted run recorded in `.tmp/intercom/FIXED-1230-A-security.md`.
