<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: shadow notes missing visibility for LLM injection control

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)

**Status:** Done
**Status Note:** REOPENED 2026-12-20 (Lane A blocksplay-A): visibility column exists but create hardcodes user_visible (shadow.ts:72), body schema has no visibility field, fetch filters only status=hidden — column unreachable. See .tmp/research/rpg-gap-world-notes-2026-12-20.md gap 2.1.
**Priority:** medium
**Effort:** Medium

## Summary

**Where**: src/db/schema-manifest.ts (shadow_notes)

**What**: status field is user-reveal only — spec §Shadow Note Rules requires injection-independent visibility column.

**Fix**: Add a separate visibility column that is independent of user-reveal status and gates LLM injection.

**Source**: FEAT-006 gap audit (.tmp/audit/SYNTHESIS.md)

## Resolution

Already fixed on dev by `a56735afb` (`feat(db): shadow_notes TTL + author_type columns + LLM filter`).
Verified 2026-09-21 against dev HEAD `b85385c85`:

- `src/db/schema-manifest.ts:781` — `visibility` column exists on shadow_notes, separate from `status` (user-reveal).
- Same commit wires the LLM-injection filter to gate on `visibility` (not on `status`).
- Cross-references: `BUG-shadow-notes-table-missing-ttl-visibility-author-type-column` is also ✅ Resolved (same commit).

No code change required.

## Reopen (2026-12-20, Lane A)

Prior Done claim conflicts with live code per research dossier above. Fix in rpg-blocks-play-1220: accept `visibility` (user_visible|hidden, existing enum) in ShadowNoteBody + GM panel UI; gmNotes fetch filters by visibility (hidden = gm_only semantics: GM-role chats only; user_visible = shared: injects in any role since user already sees it on surface); injectable entries carry player visibility for user_visible notes. Migration none — map design vocab gm_only/gm_and_assistant onto existing enum: hidden->gm_only, user_visible->gm_and_assistant/shared.

## Acceptance Criteria

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

**Resolved:** 2026-12-21 registry-driven close: git issue 11ab631 (registry tip: 7e6743851 Konstantin Fedotov Close issue)
