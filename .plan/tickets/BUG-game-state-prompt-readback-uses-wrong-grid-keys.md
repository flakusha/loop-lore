<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Game-state prompt readback uses wrong grid keys

**Status:** Not Started
**Priority:** high
**Effort:** Medium

**Summary:**

`src/assistant/prompt/sections/game-state.ts:15-18` types `grid?: { w?, h? }` and `:41-43` summarizes `state.grid?.w/h`, but production writes only `grid.width/height` (`src/game-state/service.ts:65-106`, schema `src/validation/schemas/world-state.ts:73-81`). The section also prints `state.analysis` (`:47-52`) even though `analyzeGameState` returns analysis only as a computed view (`src/game-state/analyze.ts:75-80`) and no writer persists it. Fix the readback keys and source analysis from the stored-row service instead of a dead raw-row select (`:64-70`), and replace the test fixture that pins the malformed shape (`src/assistant/prompt/sections/game-state.test.ts:63,68-89`).

**Context:**

Distinct from `BUG-game-state-prompt-grid-keys-reject-valid-blocks.md`, which covers the emission direction (prompt example → parser). This ticket covers stored snapshot → prompt reinjection, a different code path with the same mismatch. The stale "Last analysis" reinjection is not owned by any existing ticket; `[UNVERIFIED]` no runtime prompt was captured by the scout.

**Acceptance Criteria:**

- [ ] A snapshot produced by `extractAndStore` reinjects `Grid: WxH.` into the next prompt.
- [ ] A second prompt after two snapshots carries the real movement diff, not a hand-written fixture string.
- [ ] One test asserts the prompt example and the stored shape against `GameStateSchema`, replacing the `w/h` assertion.
- [ ] Targeted prompt-section tests pass.

**Epic:** .plan/epics/epic-2d-sprite-world.md
**Related:** .plan/tickets/BUG-game-state-prompt-grid-keys-reject-valid-blocks.md, .plan/tickets/FEAT-game-state-extraction-and-analysis-pipeline.md
**Caveats:** stale state, schema drift, partial failure. If analysis stays computed-on-read, do not persist a second copy; call the existing analysis view once per prompt.
**Evidence:** src/assistant/prompt/sections/game-state.ts:15-18,41-53,62-70; src/game-state/service.ts:65-106; src/game-state/analyze.ts:75-80; src/validation/schemas/world-state.ts:73-81; src/assistant/prompt/sections/game-state.test.ts:63,68-89; .tmp/research/inchat-canvas-extra-gaps-backend-2026-12-05.md §2.
