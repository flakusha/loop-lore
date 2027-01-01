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

## Resolution (2026-12-30)

Verified shipped on dev; branch `next-cycle-1230`:

- Storage: `src/db/migrations/053_saved_searches.ts:15-36` creates `saved_searches`
  (`user_id` owner, nullable `chat_id` FK ON DELETE CASCADE, query + JSON filter snapshot,
  `idx_saved_searches_user_id` and `idx_saved_searches_user_chat`).
- Routes: `src/routes/chats/saved-searches.ts:105-294` — GET list, POST, PUT `/:id`,
  DELETE `/:id`; every statement is scoped by session `user_id`, and a non-null `chatId`
  is authorized through `checkChatAccess` (`:155`). Mounted at
  `src/routes/chats/index.ts:22,53`.
- Tests: `src/routes/chats/saved-searches.test.ts`; targeted run: 119 pass / 4 skip / 0 fail
  across 8 suites (with message bulk + gallery).
- Note: the prior resolution text referenced `054_saved_searches.ts` and an uncommitted
  worktree; the migration landed renumbered as `053_saved_searches.ts`. No frontend UI is
  specified by this ticket's acceptance criteria.
