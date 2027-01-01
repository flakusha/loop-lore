<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Invisible Note Scope Global Local Temporal Random

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-gm-shadow-notes
**Tags:** notes, scope, visibility

**Summary:**
Notes scoped globally, locally, temporally, randomly, by interaction, by standing, by relationship.

**Context:**
A "note" here is a GM-only annotation that ties to scope tags (where it applies, when it applies, who it applies to). Reuses `shadow_notes` schema from `epic-gm-shadow-notes`.

**Acceptance Criteria:**
- Add `note_scope` table (note_id, scope_kind enum, scope_value) with kinds: `global | local | temporal | random | interaction | standing | relationship`.
- Resolution: when generating chat, the assistant pulls only those shadow notes whose scopes resolve against the active chat context (location, time, actor standings, relationship graph).
- Random scope rolls once per chat and pins to the roll result.
- Tests: scope filter pulls exactly matching notes; random scope stable per chat.

## Verification

Verified 2027-01-01 against current source:

- No `note_scope` table or migration exists in `src/db/migrations/` or `src/db/migrations/fixtures/consolidated-schema-golden.json`.
- Only note-scoping primitive: `whitenotes.scope` enum `scene|chapter|session|world` (`src/db/migrations/012_content_blog.ts:37`, `src/db/enums-gm.ts`, `src/routes/gm-notes/schemas.ts:59`); it is a declarative label only (no resolution/filtering by context in `src/assistant/prompt/sections/gm-notes.ts`).
- `src/chat/types/context.ts:31` `EventRef` type `global | local | random` is unrelated (event references, not note scopes).
- No `interaction|standing|relationship` scope kinds or scope-resolution logic in gm-notes retrieval; premise valid, status left Not Started.
