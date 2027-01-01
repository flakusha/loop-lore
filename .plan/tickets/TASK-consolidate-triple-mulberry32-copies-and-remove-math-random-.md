<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Consolidate triple mulberry32 copies and remove Math.random from random-events

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

2026-12-05 re-verification: `src/autonomy/rng.ts:23-32,68-73` already ships the canonical `mulberry32`/`hashSeed`/`deriveTickRng`, and `src/worlds/resource-core.ts:80` still carries a duplicate. `src/chat/random-events.ts:125,192` uses `Math.random`; shipped presets default `seed: null` (`src/autonomy/config/presets.ts:31,38,45,55`), so determinism is opt-in. Consolidate callers onto the shared util, inject `deriveTickRng` into random-events, and add opt-in seeded presets so `FEAT-2d-world-seeded-procgen-stub-then-populate-location-sync` gets reproducible demo data without changing live default behaviour. Evidence: `.tmp/research/inchat-canvas-worldgen-nav-2026-12-05.md` §1, §5.5.

**Context:**

Keep the canonical util in `src/autonomy/rng.ts`; remove the duplicate in `src/worlds/resource-core.ts` and check `src/rpg/bestiary.ts` before deleting any further copy. Seed derivation must stay stable — a changed seed silently rewrites world content. The older unbound ticket `TASK-2d-world-review-shared-seeded-rng-util-for-deterministic-pro.md` is corrected to point here as the canonical slice.

**Acceptance Criteria:**

- [ ] A single `mulberry32` implementation remains in `src/`; resource-core imports the shared helper.
- [ ] `random-events.ts` accepts an injected RNG and reproduces a run from the same seed.
- [ ] At least one opt-in seeded preset produces the same skeleton twice; default `seed: null` behaviour is unchanged.
