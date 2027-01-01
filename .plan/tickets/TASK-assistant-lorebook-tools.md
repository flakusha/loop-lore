<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Assistant lorebook tools

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-assistant-entity-access

## Summary

Add /lore-search, /lore-add, /lore-update assistant commands (new epic-assistant-entity-access feature area) over world_lore_entries/actor_lore_entries, registered with read-lore/write-lore capability tags; write path requires owner role + user confirmation per epic-assistant-gm-flows gating.

## Acceptance Criteria

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated

## Status Notes

Scope note (review-directed): this lane ships the READ-ONLY half — /lore-list, /lore-search, /lore-show over the existing `world_lore_entries` / `actor_lore_entries` tables, registered opt-in (`available: false`) with the read-only `read-lore` capability tag. The ticket's original /lore-add + /lore-update write commands (owner role + user confirmation per epic-assistant-gm-flows) are intentionally NOT built here; file them separately when the write flow lands.

Implementation: queries live in `src/assistant/lore/query.ts` (list/search/ref/get, LIKE metacharacters escaped with an explicit `ESCAPE '\'` clause); the command file `src/assistant/commands/lore.ts` only parses arguments, enforces access (world entries via `requireWorldAccess` for the entry's world; actor entries owner-scoped on `actors.owner_id` with the missing==denied wording) and formats output. No migration, no schema change, no config key, no raw SQL in the command file.

Tests: `src/assistant/commands/lore.test.ts` (16) + `src/assistant/lore/query.test.ts` (6) — list/search/show, empty results, permission-denied (other user's private world + other user's character lore), input validation, LIKE escaping.
