<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: 2D world review: shared seeded-RNG util for deterministic procgen

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-2d-sprite-world
**Summary:** Shared seeded-RNG util (mulberry32 + string hash) with tests.
**Context:** epic-2d-sprite-world procgen; random-events.ts uses Math.random.
**Acceptance Criteria:** Same seed reproduces; random-events accepts injected RNG.

## Summary

2026-12-05 correction: the premise "no seeded RNG exists in src" is false — `src/autonomy/rng.ts:23-32,68-73` already ships `mulberry32`/`hashSeed`/`deriveTickRng`. The real residual is consolidation and opt-in determinism: `src/worlds/resource-core.ts:80` duplicates `mulberry32`, `src/chat/random-events.ts:125,192` still calls `Math.random`, and all shipped presets use `seed: null` (`src/autonomy/config/presets.ts:31,38,45,55`). Do not create a second RNG util; canonical slice is `.plan/tickets/TASK-consolidate-triple-mulberry32-copies-and-remove-math-random-.md`. `TASK-replayability-session-seeded-random-tables` is session tables (migration 035), not a code util — no overlap.

## Acceptance Criteria

- [ ] No new RNG util is added; this ticket is satisfied by the consolidation ticket above.
- [ ] Same seed reproduces a worldgen run via an opt-in preset; default `seed: null` behaviour is unchanged.
- [ ] Targeted RNG/resource-core tests pass.
