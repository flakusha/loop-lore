<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Author-note distinct column decision: add DB column vs reuse post-history

**Status:** Done
**Priority:** low
**Effort:** Small
**Epic:** epic-context-injection-templates

**Summary:**

No description provided.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

## Resolution (2026-12-17)

Decision taken: **add the distinct DB column**. Migration
`src/db/migrations/046_chat_author_note.ts` adds nullable `chats.author_note`;
shipped in the chat-menu-image-parity stack landed on dev as `9efd1964e`
(2026-12-17). Wiring: `ChatUpdateBody.authorNote` (validate/schemas/chat.ts) →
manage route explicit-field gate → CRUD trim-to-NULL
(`src/chat/service/crud/update.ts`) → prompt assembly precedence in
`effectiveAuthorNote` (`src/assistant/prompt/sections/author-note.ts`,
chat override > actor `post_history_instructions` > skip, XML-wrapped) →
preview route + settings modal (`_prompt.html`, `chat-prompt-template.ts`
`saveAuthorNote`). Dual-injection contract updated on
`BUG-author-note-section-duplicates-post-history-instructions-sam.md`.
Evidence: DB-backed cases in `src/routes/chats/manage.test.ts` (save/clear/
whitespace-to-NULL/member 403/preview fall-through) and
`src/assistant/prompt/sections/author-note.test.ts`.
