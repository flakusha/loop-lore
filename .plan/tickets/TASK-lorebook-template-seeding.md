<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Lorebook Template Seeding (Character + World Config)

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** P1 — High
**Effort:** Medium
**Type:** Feature Task / Coordination
**Tags:** lorebook, config, templates, seeding, characters, worlds
**Epic:** epic-character-core-system
**Related:** TASK-char-template-full-model-coverage, TASK-world-template-full-model-coverage,
TASK-lorebook-export, TASK-character-spec-adopt-sillytavern-extensions

## Summary

Lorebook is a first-class, cross-cutting entity (`actor_lore_entries` for characters,
`world_lore_entries` for worlds) with advanced runtime features (cooldowns, activation,
audience scope) and CCv2/CCv3 import. But it has **no config-template authoring surface** —
a character or world YAML cannot include lorebook entries; only import or runtime UI can.
This task adds lorebook-entry authoring to character/world config templates and seeds them.

## Background

Gap analysis (`.tmp/creative-content-systems-gap-analysis.md`, 2026-08-23): lorebook runtime
is advanced vs famous systems (SillyTavern character_book, AI Dungeon lore), but the config
bridge is missing. `TASK-lorebook-export` covers export round-trip, not config seeding. The
character/world coverage tickets list `lorebook` under extensions but do not specify entry
seeding — this task makes it concrete and cross-cutting.

## Work

1. **Extend `CharacterTemplate`** (`src/config/sections/characters/types.ts`) with:
   - `lorebook?: LorebookEntryTemplate[]` (keys, content, insertion order/depth, token budget,
     cooldown, activation, audience scope — mirrors `LorebookEntry`)
2. **Extend `SeedWorld` / `SeedLocation`** (`src/config/schema/seeding.ts`) with the same
   `lorebook?: LorebookEntryTemplate[]` block.
3. **Seed logic:** in `seedTemplate` (`src/characters/seed/templates.ts`) and `seedWorlds`
   (`src/seeding/worlds.ts`), persist lorebook entries into `actor_lore_entries` /
   `world_lore_entries` by reusing the existing CCv2/CCv3 normalizer/importer mapping
   (`src/characters/normalizers/shared.ts`, `src/routes/import/lorebook.ts`).
4. **Example configs:** add `lorebook` examples to `configs/templates/character.example.yaml`
   (+ toml) and the new `configs/templates/world.example.yaml` (+ toml).
5. **Tests:** round-trip (seed → read → export) for lorebook entries.

## Acceptance Criteria

- A character YAML can seed lorebook entries (persisted to `actor_lore_entries`).
- A world/location YAML can seed lorebook entries (persisted to `world_lore_entries`).
- Seeding reuses existing normalizer/importer mapping (no schema fork).
- Example configs demonstrate the `lorebook` block.
- Round-trip test: seed with lorebook → export → lorebook present.
- Linked from `TASK-char-template-full-model-coverage` / `TASK-world-template-full-model-coverage`.

## Related Files

- `src/config/sections/characters/types.ts`
- `src/config/schema/seeding.ts`
- `src/characters/seed/templates.ts`, `src/seeding/worlds.ts`
- `src/characters/normalizers/shared.ts`, `src/routes/import/lorebook.ts`
- `src/characters/exporters/shared.ts` (`LorebookEntry`)
- `configs/templates/character.example.yaml`, `configs/templates/world.example.yaml`

## Resolution

Implemented in wave `next-0101c` Lane C (uncommitted in worktree
`tree/next-0101c`; evidence `.tmp/intercom/FIXED-next-0101c-C-lorebook-seed.md`).

- **Character template type:** `lorebook?: LorebookData` added to
  `CharacterTemplate` (`packages/core/src/config/sections/characters/types.ts:92`,
  import at `:5`), reusing the canonical `LorebookData`
  (`src/characters/spec/lorebook.ts:10`) — no third entry type.
- **World seed type:** `lorebook?: LorebookData` added to `SeedWorld`
  (`packages/core/src/config/schema/seeding.ts:89`, import at `:23`).
- **Character seeding:** on creation only (existing actors return early),
  `seedTemplate` calls the existing `importLorebook`
  (`src/characters/seed/templates.ts:163`, import at `:13`) so entries land
  in `actor_lore_entries` through the card-import mapping.
- **World seeding:** on world creation only, `seedWorlds` calls
  `seedWorldLore` (`src/seeding/worlds.ts:98`, helper at `:178`) which
  mirrors `importLorebook`'s field mapping onto `world_lore_entries`
  (the world-import bundle mapping); `importLorebook` itself only writes
  the actor table, so a world variant is required.
- **Example configs:** lorebook sections added to
  `configs/templates/character.example.yaml` and `.toml`; new
  `configs/templates/world.example.yaml` and `.toml` demonstrate the
  `lorebook` block for `SeedWorld`.
- **Tests:** `src/characters/seed/templates-lorebook.test.ts` (seed →
  read rows → `exportActorLorebook` round-trip; re-seed idempotent) and
  `src/seeding/worlds-lorebook.test.ts` (seed into `world_lore_entries`;
  re-seed idempotent) — 3 pass / 0 fail.
- **Schemas:** `bun run schemas:check` green with no regeneration needed
  (generated JSON schemas do not embed these interface fields).

Residual: `SeedLocation` lorebook was out of brief scope (world-level
only); per-location lore can reuse `seedWorldLore` when filed.

## Notes

- Cross-cutting: coordinate with both character + world coverage tickets; do not duplicate
  their extension work — this task is the lorebook-specific seeding implementation.
