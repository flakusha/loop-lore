<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Browser coverage for canvas and VN writeback

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

No browser spec covers canvas render/click, VN choice→location write-back, a real pending-choice 409, or inventory/battle panel actions. The only related spec stubs `pending_choice` (`tests/e2e/flows/browser/send-gate-reasons.browser.ts:15-19,38`), other flows merely suppress the by-design game-state 404 (`tests/e2e/helpers/htmx-alpine.ts:47-49`), and `src/frontend/alpine/game-canvas` has no unit tests. Add one `tests/e2e/flows/browser/canvas-world.browser.ts` using the existing `browser-server`/`seed` helpers.

**Context:**

`TASK-no-browser-test-vn-scene-view-battle-ui-command-palette.md` covers VN scene view/battle UI/command palette only; the agent canvas-runner ticket is a harness, not product e2e. This ticket targets the four in-chat flows filed in this batch, without changing production code.

**Acceptance Criteria:**

- [ ] Canvas renders a seeded state and a token click fills the detail panel.
- [ ] VN choice selection changes the chat location via the existing PUT.
- [ ] A real `pending_choice` 409 recovers with the returned `sceneIndex` (no stubbed flag).
- [ ] Inventory and battle panels open and one action round-trips; targeted e2e suite passes.

**Epic:** .plan/epics/epic-e2e-integration-testing.md
**Related:** .plan/tickets/TASK-no-browser-test-vn-scene-view-battle-ui-command-palette.md, .plan/tickets/TASK-wire-game-canvas-clicks-to-travel-and-vn-select-endpoints.md, .plan/tickets/TASK-in-chat-inventory-panel-reusing-inventoryfactory.md, .plan/tickets/TASK-tui-vn-choice-question-prompts-inline.md
**Caveats:** flakiness, stale state, parallelism. Seed each scenario with a fresh chat; do not replace real server responses with writable pending flags.
**Evidence:** tests/e2e/flows/browser/send-gate-reasons.browser.ts:15-19,38; tests/e2e/helpers/htmx-alpine.ts:47-49; tests/e2e/helpers/browser-server.ts; tests/e2e/helpers/seed.ts; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §7.
