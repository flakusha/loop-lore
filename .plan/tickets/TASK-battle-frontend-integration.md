<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Battle Frontend Integration

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Priority:** P0
**Effort:** High
**Epic:** epic-frontend-backend-integration
**Tags:** battle, frontend, combat, ui

## Summary

Create the full battle interface for turn-based combat. Backend routes exist at `/api/battle/*` (equipment, social, NPC, weather, resolution, morale) but no frontend UI exists.

## Current State

- No frontend code for battle
- Backend has full battle system in `src/rpg/combat.ts` + `src/routes/battle.ts`
- Battle UI epic (`epic-battle-ui.md`) has detailed component specs but no implementation

## What to Implement

### Phase 1: Core Battle Display

- Battle screen container with responsive layout
- Health/mana/stamina bars for all participants
- Status effect badges (buffs/debuffs)
- Turn order visualization (current turn, queue, initiative)

### Phase 2: Action Selection

- Action button grid (attack, defend, item, spell, ability, flee, negotiate)
- Target selection modal (single, area, self)
- Action cost display (mana, stamina, items)
- Cooldown indicators
- Action confirmation dialog

### Phase 3: Battle Log

- Scrollable battle history
- Filter by action type
- Expandable details

### Phase 4: Skill Checks

- Dice roll animation
- Result display (success/failure/critical)
- Modifier breakdown
- Narrative result text

## Files to Create

- `src/frontend/battle/battle-screen.ts` — Main battle page
- `src/frontend/battle/battle-state.ts` — State display component
- `src/frontend/battle/action-selector.ts` — Action selection UI
- `src/frontend/battle/battle-log.ts` — Battle log component
- `src/frontend/battle/skill-check.ts` — Dice roll animation
- `src/frontend/battle/health-bar.ts` — Reusable health bar
- `src/frontend/battle/status-effects.ts` — Status effect badges
- `src/frontend/alpine/battle.ts` — Alpine.js battle logic
- `src/components/battle/battle-screen.html` — Battle screen template
- `src/components/battle/action-selector.html` — Action selector template

## Acceptance Criteria

- [ ] Battle screen with full layout
- [ ] Health/mana/stamina bars for all participants
- [ ] Status effect badges
- [ ] Turn order visualization
- [ ] Action selection interface with all action types
- [ ] Target selection for single/area/self actions
- [ ] Action cost and cooldown display
- [ ] Battle log with scrollable history
- [ ] Skill check UI with dice roll animation
- [ ] SSE connection for real-time updates
- [ ] Mobile responsive design
- [ ] Keyboard navigation

## Related

- `epic-battle-ui.md` — Battle UI epic (detailed specs)
- `epic-battle-action-systems.md` — Backend battle systems
- `epic-battle-integration-gaps.md` — Battle integration
- `TASK-battle-screen.md` — Existing task (needs updating)
- `TASK-battle-state-display.md` — Existing task
- `TASK-battle-action-selector.md` — Existing task
- `TASK-battle-log.md` — Existing task
- `TASK-skill-check.md` — Existing task

## Resolution (2027-01-01)

The battle UI shipped as the chat-embedded panel rather than a standalone page; the stale Current State section above predates that landing.

- Full panel surface: `src/frontend/battle/panel.ts`, `render.ts`, `commands.ts`, `target-selection.ts`, `action-cost.ts`, `health-bar.ts`, `status-effects.ts`, `environmental-effects.ts`, `turn-order.ts`, `battle-log.ts`, `end-card.ts`, `panel-live.ts`, `panel-focus.ts`, `api.ts`; mounted via `src/frontend/alpine/chat-battle.ts:27-65` and updated through `battle-*` actions in `src/frontend/alpine/chat-actions/battle.ts:214-231`; shortcuts `src/frontend/alpine/shortcuts.ts:48-56`.
- Skill-check UI with dice animation: `src/frontend/battle/skill-check-display.ts` (chip) and `src/frontend/battle/skill-check.ts:15-52` (`animateDiceRoll`, reduced-motion aware), tested in `skill-check-animation.test.ts`, `battle-log.test.ts`.
- CSS/layout: `src/public/css/vn.css:961-1310`; end-of-battle overlay `src/frontend/vn/battle-result-overlay.ts`.
- Tests: `src/frontend/battle/panel.test.ts`, `panel-actions.test.ts`, `panel-live.test.ts`, `panel-focus.test.ts`, `commands.test.ts`, `target-selection.test.ts`, `action-cost.test.ts`, `health-bar.test.ts`, `turn-order.test.ts`, `battle-log.test.ts`, `status-effects.test.ts`, `environmental-effects.test.ts`, `skill-check-animation.test.ts`.
- Deviation: real-time updates use refresh-driven command-action rerenders, not a dedicated SSE channel; backend lacks area-target multi-select verbs and cooldown/mana/stamina/position/phase payloads, so those AC items remain unfunded rather than unimplemented.
