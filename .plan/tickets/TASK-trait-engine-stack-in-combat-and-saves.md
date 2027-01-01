<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: trait-engine stacking in combat attacks and saves

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** stale state, observability

**Summary:**

Route combat attacks and saves through the shipped trait engine: trait modifiers from applyTraits/rollWithTraits stack on top of abilityModifier (additive, no replacement, no max). Balance tests assert stacked totals. Decision settled: PLAN-index-1214g S4.2.

**Context:**

Evidence: engine shipped (src/rpg/dice/trait-roll.ts) under Done TASK-character-stat-modifiers-and-trait-application-engine, but src/rpg/combat/attacks.ts and saves.ts still use abilityModifier only (grep applyTraits|rollWithTraits in src/rpg/combat: none, 2026-12-16). The wiring leg is this ticket; the engine ticket does not cover it. Sources: .tmp/intercom/PLAN-index-1214g.md S2 #2, .tmp/intercom/FOLLOWUPS-intercom-1216.md other section, .tmp/intercom/FOLLOWUPS-research-1216.md S8.

**Acceptance Criteria:**

- [ ] Attacks and saves apply trait modifiers stacked on abilityModifier
- [ ] Balance tests pin stacked totals for representative trait fixtures
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 0e4e0c8
