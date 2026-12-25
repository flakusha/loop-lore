<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: keybinding modes modal layer (settings switch)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** platform differences

**Summary:**

Add a keybinding-modes modal layer behind a settings switch. Priority split from source: TUI is P0, web is P2, so the TUI modal layer lands first and the web leg follows only at P2, not in the same pass.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (keybinding modes modal layer, settings switch; TUI P0/web P2) citing FOLLOWUPS-research-1216.md S1.

**Acceptance Criteria:**

- [ ] Settings switch added for keybinding modes modal layer (default preserves current keybindings)
- [ ] TUI (P0): modal keybinding layer active when the switch is on, inert when off
- [ ] Web (P2): modal keybinding layer only at P2 priority; explicitly deferred in this ticket notes if the TUI leg lands first
- [ ] Tests cover switch on/off behavior for the TUI leg
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 49c43ad
