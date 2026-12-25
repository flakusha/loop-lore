<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: saved searches (per-user storage, optional chat flag)

**Status:** Done
**Priority:** low
**Effort:** Small
**Caveats:** authorization, stale state

**Summary:**

Persist saved searches (query + filters) per user, with an optional chat_id flag scoping a saved search to a chat; listing returns own searches (chat-flagged filtered by chat when in one). Decision settled: PLAN-index-1214g S4.5.

**Context:**

Evidence: no savedSearch/saved_search anywhere in src (grep 2026-12-14). Sources: .tmp/intercom/PLAN-index-1214g.md S6 E9, .tmp/intercom/FOLLOWUPS-intercom-1216.md deferred contracts, .tmp/intercom/FOLLOWUPS-research-1216.md S8.

**Acceptance Criteria:**

- [x] Per-user saved-search storage with nullable chat scope flag
- [x] List returns own searches; chat-flagged filtered by current chat
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated


git issue: d51a651

## Resolution

Implemented in worktree `next-wave-1217` (uncommitted):

- Storage: migration `054_saved_searches.ts` adds the `saved_searches` table (one row per
  saved search, `user_id` owner, nullable `chat_id` scope, filter snapshot as JSON).
- Routes: `src/routes/chats/saved-searches.ts`, mounted in the chats barrel - GET list,
  POST, PUT `/:id`, DELETE `/:id`. Every statement is scoped by the session `user_id`, and
  a non-null `chatId` is authorized through `checkChatAccess`.
- Tests: `src/routes/chats/saved-searches.test.ts` - 9 pass / 0 fail.
- Schema suites: 127 pass / 0 fail (schema-sync, migrations, migration-roundtrip) and
  2 pass / 0 fail (consolidated-schema equivalence, golden fixture updated).
- Docs: `docs/reference/api.md` regenerated with the four new operations.

FK note: `chat_id` is ON DELETE CASCADE by design - a chat-scoped search is deleted
with its chat rather than silently promoted to global.

Merge note: migration `046` collides with the unlanded `chat-menu-image-parity-1216`
branch's `046_chat_author_note.ts`; renumber one of them at merge time (neither is shipped).
