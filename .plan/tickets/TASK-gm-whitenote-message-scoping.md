<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: GM whitenote message scoping

**Status:** Done
**Status Note:** Verified 2027-01-01 — `whitenotes.message_id` nullable FK present (`src/db/schema-gm.ts:46`, migration `012_content_blog.ts:42`, manifest `schema-manifest.ts:1997`); create validates same-chat message anchor and stores null for chat-scoped notes (`src/routes/gm-notes/schemas.ts:60-62`, `src/routes/gm-notes/whitenotes.ts:49-69`); prompt labels `[message <id>]` (`src/assistant/prompt/sections/gm-notes.ts:31,195-196`); tests `src/routes/gm-notes.test.ts:343-451`, `src/assistant/prompt/sections/gm-notes.test.ts:101-147`. Spec `docs/spec/gm-shadow-notes.md:11` still describes whitenotes as chat-scoped (no doc line added).
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-gm-shadow-notes

**Summary:**

Reconcile the whitenote design (message-scoped via message_id) with the chat-scoped schema in src/db/schema-gm.ts; add message_id attachment or amend the design.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated
