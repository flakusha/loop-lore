<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: MessagesQuery lost pagination fields (page/pageSize/parentId/translateLocale)

**Status:** Done
**Priority:** high
**Effort:** Small
**Epic:** epic-chat-context-optimization

**Summary:**

`MessagesQuery` in `src/validation/schemas/messages.ts` carried only
`format` and `spoilerFree`, losing `page`, `pageSize`, `parentId`, and
`translateLocale`. Consumers still read those fields from the query type:
`MessageListQuery` (`src/routes/messages/list-page.ts:28-37`) declares all
four, the loop-lore facade spreads `MessagesQuery.properties` into its
`chat.history` body (`src/integrations/loop-lore-facade/ops/chat.ts:42-48`)
and reads `parsed.page` / `pageSize` / `parentId` / `translateLocale`
(`chat.ts:209-212`). The lost fields broke `bun run typecheck:backend`
(TS2339 at `chat.ts:209-212`) and silently dropped the pagination DoS
guard the route tests pin (`pageSize` max 200,
`src/validation/schemas/messages.test.ts:285-313`).

**Context:**

`GET /api/v1/chats/:id/messages` validates its query with `MessagesQuery`
(`src/routes/messages/read.ts:47`), so any client-supplied `page` /
`pageSize` / `parentId` / `translateLocale` was rejected or ignored at
the schema layer while the list pipeline (`listChatMessagesPage`)
expects them. `MessageVariantQuery` and `MessageReadQuery` were
unaffected.

**Acceptance Criteria:**

- [x] `MessagesQuery` restores `page` (optional numeric, min 1,
  default 1), `pageSize` (optional numeric, min 1, max 200,
  default 20), `parentId` (optional string), and `translateLocale`
  (optional string, minLength 1, maxLength 35), keeping `format`
  and `spoilerFree`
- [x] `bun run typecheck:backend` reports no errors in
  `src/validation/schemas/messages.ts` or the facade chat ops
- [x] `src/validation/schemas/messages.test.ts` pagination tests pass

## Resolution

Fixed in wave `next-0101c` lane A: fields restored in
`src/validation/schemas/messages.ts` with the bounds and defaults
above (matching the shared pagination pattern in
`src/validation/schemas/actors.ts:125-126`).