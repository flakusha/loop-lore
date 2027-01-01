<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Quests, Random Encounters & Faction Structure

> **Status:** Partially implemented — the quest system shipped (consolidated engine + REST surface, including the two-axis type/category model); generic encounter rolling shipped (`src/worlds/random-encounters.ts`, imported by `src/routes/worlds/encounter-routes.ts`), while travel-phase encounter table seeding and faction structure are design-only. Authoritative source is `src/` and AGENTS.md.

## Implemented (quests)

- Engine: single consolidated `QuestEngine` (`src/story/quest-engine/`, consolidation commit `51a7bc01`); progress calculators `PROGRESS_CALCULATORS` (`src/story/quests/registry.ts`); `QuestConfig` union (`src/story/quest-types.ts`); `QuestType` enum (`src/db/enums-story/quests.ts`).
- Two-axis classification: `QuestType` (completion mechanic) and `QuestCategory` (`main|side|bounty|daily`, `src/db/enums-story/quests.ts`) both exist. `quests.category` is a NOT NULL column defaulting to `side` (`src/db/migrations/006_crafting_rpg.ts:62`, `src/db/schema-story.ts:322`); `QuestCategorySchema` (`src/validation/schemas/primitives.ts:59`) validates `QuestCreateBody.category` (`src/validation/schemas/story.ts:22`) and `QuestResponse.category` (`src/validation/schemas/quests.ts:35`); the create handler defaults it to `side` (`src/routes/quests/handlers.ts:154`); the quests view offers separate `type` and `category` selects (`src/views/quests.html:95-112`, `src/frontend/pages/quests.ts:74-75`).
- Tables: `quests`, `quest_progress` (`src/db/schema-story.ts`).
- Routes: `src/routes/quests/` — per-world list/create, quest CRUD, progress endpoints (tests exercise `/api/worlds/:worldId/quests`, `/api/quests/:id`, `.../progress`), mounted under `/api` via `src/routes/v1/actors-surface.ts:88`; the epic records mounting at `/api/rpg/quests`.
- Frontend: `src/views/quests.html`, `src/frontend/pages/quests.ts`.
- World-state triggers flow through `src/story/events/`.
- Generic random encounters: `rollEncounter` + template/outcome persistence (`src/worlds/random-encounters.ts`, migration 059); routes `GET /api/worlds/:worldId/encounter-templates`, `POST .../encounters/roll`, `POST .../:rollId/outcome`, `GET .../encounters/context` (`src/routes/worlds/encounter-routes.ts`); tree-walking arrival rolls (`src/locations/travel-encounters.ts`, imported by `src/locations/travel-engine.ts:27`).
- Factions: tables `factions`, `faction_memberships`, `faction_relationships`, `faction_standing` (`src/db/migrations/006_crafting_rpg.ts:574-635`); service `src/worlds/factions.ts` + `factions-relationships.ts`; routes `src/routes/worlds/faction-routes.ts`.

## Not implemented / aspirational

- Travel-phase encounter tables and per-location "location defaults" seeding — templates are only created through the template POST; arrival rolls via `src/locations/travel-encounters.ts` are gated by `assistant.encounterTriggerChance`/`encounterCooldownMinutes`.
- Faction hero/villain role taxonomy beyond `leader|officer|member|ally` — only the roles in `ck_faction_memberships_role` are modelled (`src/db/migrations/006_crafting_rpg.ts:599`).

## Unique content (compressed)

- Quest type axis (canonical, drives progress calculation): time, collection, destruction, rescue, discovery, social, composite.
- Narrative category axis (implemented on `quests.category`): main, side, bounty, daily.

## Epics

- `.plan/epics/epic-quests-encounters.md` (🟡 implementation exists; two-axis type/category model shipped)
- `.plan/epics/epic-faction-reputation.md` (Not Started)
- `.plan/epics/epic-world-locations.md`
- `.plan/epics/epic-battle-action-systems.md`
