<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: GM shadow note trigger_condition and revealed_to columns

**Status:** Done
**Status Note:** Verified 2027-01-01 — both columns present (`src/db/schema-gm.ts:30-31`, migration `012_content_blog.ts:26-27`, manifest `schema-manifest.ts:1785-1786`); `triggerCondition` accepted/bounded/control-char-stripped and `reveal` appends+dedupes `revealed_to` (`src/routes/gm-notes/schemas.ts:34`, `src/routes/gm-notes/shadow.ts:62-152`); prompt renders trigger (`src/assistant/prompt/sections/gm-notes.ts:31-120,195-196`); tests `src/routes/gm-notes.test.ts:315,454-528,640-809`, `src/assistant/prompt/sections/gm-notes.test.ts:101-147`. Spec `docs/spec/gm-shadow-notes.md` does not mention either column (no doc line added).
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-gm-shadow-notes

**Summary:**

Add the trigger_condition activation column and per-player revealed_to tracking to shadow_notes (src/db/schema-gm.ts) per the epic-gm-shadow-notes design; both fields exist in the design but have no schema column.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated
