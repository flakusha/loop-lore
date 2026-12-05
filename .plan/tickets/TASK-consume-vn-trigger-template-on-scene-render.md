<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Consume VN trigger template on scene render

**Status:** Not Started
**Priority:** high
**Effort:** Medium

**Summary:**

`evaluateTriggers(context)` is called on a location change at `src/frontend/vn/scene-renderer/render.ts:112`, but its returned template is discarded; `combatActive`, `charactersInScene`, `choiceSelected` and `sceneEnding` are hardcoded false/empty at the only production call site (`:112-120`). `applyTemplateOverrides` is consumed only from static scene config at `src/frontend/vn/scene-renderer/render-scene.ts:113-118`. Feed the evaluated trigger result into the next scene's template override, and pass real battle/choice/cast context instead of literals.

**Context:**

Trigger definitions and evaluation ship (`src/frontend/vn/templates/transition-triggers.ts:40-90,98-155`); the renderer already diffs stored location (`render.ts:110-123`) and registered listeners (`controller.ts:74-93`). The missing leg is consumption, not a new trigger engine.

**Acceptance Criteria:**

- [ ] `evaluateTriggers` result reaches `applyTemplateOverrides` on the following render; a `combat`/`choice` trigger visibly changes the scene template.
- [ ] Context flags come from live battle/choice/cast state, not literals; unknown or missing context degrades to today's behaviour.
- [ ] A repeated location change does not stack stale template overrides.
- [ ] Unit tests cover one effective trigger and the no-trigger fallback; typecheck:frontend and targeted VN suites pass.

**Epic:** .plan/epics/epic-visual-novel-mode.md
**Related:** .plan/tickets/TASK-vn-scene-template-system.md, .plan/tickets/TASK-vn-template-actions.md, .plan/tickets/TASK-chat-transfer-location.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability. Scene state is client-side; a replayed location event must be idempotent and must not leak another chat's battle state.
**Evidence:** src/frontend/vn/scene-renderer/render.ts:112-120; src/frontend/vn/templates/transition-triggers.ts:40-90; src/frontend/vn/scene-renderer/render-scene.ts:113-118; .tmp/research/inchat-canvas-chat-vn-inventory-2026-12-05.md §4 G3.
