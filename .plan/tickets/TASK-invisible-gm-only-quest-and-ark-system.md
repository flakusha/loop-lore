<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Invisible GM Only Quest And Ark System

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-gm-shadow-notes
**Tags:** quests, gm, visibility

**Summary:**
Quests and arks that are only visible to admin/GM, with tracked triggers and timeline backfills.

**Context:**
GM-only quests currently impossible: every existing quest is user-visible. The world-RPG batch calls for global/secret quests ("the secret vault was opened", "the old evil woke up", "a village was destroyed") that GM tracks but players discover through propagation.

**Acceptance Criteria:**
- Extend `quests` table with `visibility enum(gm_only|gm_and_assistant|conditional|public)`.
- Triggers: `quest_triggers(id, quest_id, kind, payload_json, fired_at nullable, created_at)`. Kinds: `time-elapsed | event | standing-change | relationship | info-propagation | admin-trigger`.
- GM UI: separate "GM/secret quest log" (`epic-gm-shadow-notes` linker).
- Timeline backfill: when a trigger fires, GM quest log records it; optionally emits a `whitenote` per `epic-gm-shadow-notes`.
- Tests: GM-only quest hidden from player UI; trigger fires on event; reveal-on-trigger updates visibility.

## Verification

Verified 2027-01-01 against current source:

- `quests` has no `visibility` column: `src/db/schema-story.ts:314-336` (`Quests` interface lists name/type/category/status/priority/giver/assignee but no visibility); `quest_triggers` does not exist in the consolidated golden schema or migrations.
- Quest list returns all non-abandoned quests with no visibility filter: `src/routes/quests/handlers.ts:120-129` (`selectFrom(quests)` filtered only by world/status).
- No separate GM/secret quest log UI in `src/components/chat/gm-panel.html` / `src/views/quests.html`.
- Reusable primitives that exist: `shadow_notes.visibility` (`hidden` = gm_only) + `trigger_condition` text (`src/db/migrations/012_content_blog.ts:14-28`), `world_timeline_events` table. `trigger_condition` is stored/metadata-only (no trigger evaluation engine in `src/`).
- Premise valid; status left Not Started.
