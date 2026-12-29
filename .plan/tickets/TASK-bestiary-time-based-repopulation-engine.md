<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Bestiary Bestiary Time Based Repopulation Engine

**Status:** In Progress
**Status Note:** 2026-12-30 lane `lane-repop-1229g` (worktree tree/next-cycle-1229g): engine implemented as `applyRepopulationTick(worldId, currentTick, db)` in `src/rpg/bestiary-repopulation.ts` (ticket's `src/bestiary/` path was stale — code lives in `src/rpg/`), dispatched via `createRepopulationDispatch` in `src/cron/jobs.ts` `autonomy.world-tick`, with optional `bypass` flag (admin force-spawn does not use this path). Rules validated inside `generation_json.repopulation` (all four fields required, no defaults). Modes `circadian` and `seasonal` implemented (seed includes current game hour / `seasonAt` season respectively — the epic's rule shape has no hour/season field); `manual` implemented as never-increment-by-tick; `harvest-regrowth` and `ecology` accepted as valid modes but deliberately skipped (no-ops) until their semantics are defined. Tests: 47 pass / 0 fail across bestiary-catalog, bestiary-repopulation, catalog-entries, repopulation-dispatch, catalog-routes; typecheck/eslint/dprint/fuzz:check green. Commit: `feat(rpg): add time-based bestiary repopulation engine` (SHA recorded in `.tmp/intercom/FIXED-lane-repop-1229g.md`). Remaining for Done: define and implement `harvest-regrowth` and `ecology` mode semantics.
**Priority:** high
**Effort:** Medium
**Epic:** epic-enemies-monsters
**Tags:** bestiary, repopulation, tick


Bestiary: Bestiary Time Based Repopulation Engine


- [ ] Implementation complete
- [x] Tests passing
- [ ] Documentation updated

**Summary:**
Tick-driven engine that adds new entities to a location based on the species repopulation rule.

**Context:**
Bestiary entries declare a repopulation rule (mode, interval, cap, probability per tick). The world tick scheduler (see `epic-actor-autonomy-story-drive` and `epic-time-scale`) needs a hook to call this engine on each tick. Replenishment must not exceed `cap`, must respect game-time, and must consume ecology pressure input.

**Acceptance Criteria:**
- `src/bestiary/repopulation.ts` exports `applyRepopulationTick(worldId, currentTick, db)`: iterates species where `interval` elapsed since `lastSpawnTick`, rolls `probabilityPerTick`, increments population row count up to `cap`.
- Modes: `circadian` (game-hour-of-day), `seasonal` (game-day-of-year), `harvest-regrowth`, `manual`, `ecology` (driven by ecology engine).
- Called from world-tick service with optional bypass flag (admin force-spawn does NOT use this path).
- Tested with frozen time: 100 ticks advance, cap respected, no race vs simultaneous force-cull (transactional update).


git issue: 8ff87a5
