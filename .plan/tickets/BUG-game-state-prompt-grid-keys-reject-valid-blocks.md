<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Game-state prompt grid keys reject valid blocks

**Status:** Done
**Priority:** critical
**Effort:** Medium

**Summary:**

The injected game-state prompt tells the model to emit `{"grid":{"w":10,"h":8}}` (`src/assistant/prompt/sections/game-state.ts:33,36`), while the parser requires `grid.width` and `grid.height` (`src/game-state/service.ts:212-219`), the route response schema does the same (`src/validation/schemas/world-state.ts:73-81`), and the repo spec uses `width`/`height` (`docs/spec/game-canvas.md:37,85`). A model that follows the injected prompt therefore produces a block that is warned-and-dropped and the canvas keeps its placeholder. One-line prompt fix plus a regression test that parses the exact prompt example. P0: the shipped LLM-to-canvas handoff is broken on spec-compliant output.

**Context:**

The extractor, store hook, service, GET route and canvas all ship; only the prompt's example disagrees with the schema. Prefer aligning the prompt to the route schema/spec over widening `safeParse`, so there is one grid contract.

**Acceptance Criteria:**

- [ ] The prompt example emits `grid.width` and `grid.height`; no `w`/`h` example remains in the injected section.
- [ ] A block copied verbatim from the prompt survives `extractAndStore` and reaches `GET /api/v1/chats/:id/game-state`.
- [ ] A regression test pins the prompt example against `worldStateSchema`/`safeParse`.
- [ ] Typecheck and the game-state/canvas targeted suites pass.

**Epic:** .plan/epics/epic-2d-sprite-world.md
**Related:** .plan/tickets/FEAT-game-state-extraction-and-analysis-pipeline.md, .plan/tickets/FEAT-2d-interactive-game-canvas-for-chat-scenes.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability. Prompt and parser must change atomically; a split rollout drops blocks again.
**Evidence:** src/assistant/prompt/sections/game-state.ts:33,36; src/game-state/service.ts:212-219; src/validation/schemas/world-state.ts:73-81; docs/spec/game-canvas.md:37,85; .tmp/research/inchat-canvas-worldgen-nav-2026-12-05.md §2.
**Resolution:** Already fixed on dev by landing cd8503552.
