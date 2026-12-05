<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: VN choice focus and live state after select

**Status:** Not Started
**Priority:** medium
**Effort:** Medium

**Summary:**

`renderChoices()` calls `container.replaceChildren()` (`src/frontend/vn/choice-cards-render.ts:40`) and puts `aria-selected="true"` on a plain `<button>` (`:46,63`); selection and custom submit re-render (`src/frontend/vn/choice-cards-select.ts:229,272-281`), and the question renderer replaces children too (`src/frontend/vn/question-cards-render.ts:42`). No live region exists in `src/frontend/vn`, and the hover transform (`src/public/css/vn.css:274-289`) is outside the reduced-motion blocks. Restore focus after re-render, announce outcome, use a valid button/listbox state and cover reduced motion.

**Context:**

`TASK-tui-vn-choice-question-prompts-inline.md` owns TUI prompt parity, not card-level focus; reduced-motion tickets set policy but do not name these cards. Focus loss after re-render is [UNVERIFIED] at runtime (browser-standard inference).

**Acceptance Criteria:**

- [ ] After selection, focus lands on the next available card or a stable container.
- [ ] A polite live region announces selected/skipped/failed choices.
- [ ] `aria-selected` is replaced by `aria-pressed` on buttons, or by valid listbox/option roles.
- [ ] Hover transform is disabled under reduced motion; targeted VN a11y checks pass.

**Epic:** .plan/epics/epic-accessibility-input.md
**Related:** .plan/tickets/TASK-tui-vn-choice-question-prompts-inline.md, .plan/tickets/TASK-no-browser-test-vn-scene-view-battle-ui-command-palette.md, .plan/tickets/TASK-vn-cast-server-producer.md
**Caveats:** accessibility, stale state, partial failure. Preserve the existing choice→location contract; a11y re-render must not double-submit.
**Evidence:** src/frontend/vn/choice-cards-render.ts:40,46,63,84-114; src/frontend/vn/choice-cards-select.ts:229,272-281; src/frontend/vn/question-cards-render.ts:42; src/public/css/vn.css:259-263,274-289,1277-1285; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §4.
