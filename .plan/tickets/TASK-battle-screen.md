<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Battle Screen

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Status Note:** superseded as a standalone page — the battle screen shipped as the chat-embedded panel (`src/frontend/battle/panel.ts`, mounted by `src/frontend/alpine/chat-battle.ts`); updates are refresh-driven, not SSE. Remaining battle gaps are tracked in `epic-battle-ui.md`.
**Priority:** P0 — Critical
**Caveats:** superseded — no new code; stale-state risk if the chat battle panel regresses
**Effort:** Medium
**Type:** Feature Task
**Tags:** battle, frontend, ui
**Epic:** epic-battle-ui
**Also Linked:** epic-frontend-backend-integration.md
**Superseded By:** TASK-battle-frontend-integration.md (comprehensive integration task)

## Summary

Main battle page layout integrating all battle components (state display, action selector, log).

## Core Features

- Battle screen container
- Component integration
- Responsive layout
- Real-time updates via SSE
- Mobile responsive

## Acceptance Criteria

- [ ] Battle screen with full layout
- [ ] Components integrated: state display, action selector, log
- [ ] SSE connection for real-time updates
- [ ] Mobile responsive design
- [ ] Keyboard navigation

## Implementation Notes

- Use htmx + Alpine.js
- Integrate with existing `src/rpg/` systems
- Connect to `battle-state-display` and `battle-action-selector` tasks

## Files to Create

- `src/frontend/battle/battle-screen.ts`
- `src/frontend/battle/battle-layout.ts`

## Related Tasks

- TASK-battle-state-display.md — Health/status display
- TASK-battle-action-selector.md — Action buttons

## Resolution (2027-01-01)

Superseded as a standalone page; shipped as the chat-embedded battle panel (the Status Note above remains accurate).

- Panel build/mount: `src/frontend/battle/panel.ts` (`mountBattlePanel`/`renderBattle`/`destroyBattlePanel`; roster, target picker, actions, log and end card wired in `render` around `:174-238`), mounted from the chat input area by `src/frontend/alpine/chat-battle.ts:27-65` and driven by `battle-*` command actions in `src/frontend/alpine/chat-actions/battle.ts:214-231`.
- Keyboard navigation: focus cycling in `src/frontend/battle/panel-focus.ts`, action slots in `src/frontend/battle/panel-live.ts:18-43` and `src/frontend/alpine/shortcuts.ts:48-56`.
- Mobile/responsive CSS: `src/public/css/vn.css:961-1310` (`.battle-panel*`, roster, target, actions, log).
- Deviation: real-time updates are refresh-driven command-action rerenders (`battle-started`/`battle-updated`/`battle-status`/`battle-ended`), not a dedicated SSE channel.
- Tests: `src/frontend/battle/panel.test.ts`, `panel-live.test.ts`, `panel-focus.test.ts`.
