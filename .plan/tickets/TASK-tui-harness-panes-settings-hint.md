<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: TUI harness panes settings hint

**Type:** TASK
**Status:** Not Started
**Priority:** P2
**Effort:** Small
**Tags:** tui, harness, ux
**Caveats:** Keep the hint in agreement with actual key handlers; do not add new actions.

**Summary:** The TUI harness settings hint omits implemented add/edit keys.

**Context:** The settings pane hint advertises only a subset of settings controls. The settings action handler implements add (`a`) and edit (`E`) alongside delete (`d`), toggle (`t`), and metrics (`m`). Update the hint to list all implemented settings keys and keep a regression assertion tying the hint to the action set.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] TUI harness pane hint lists implemented keys and an assertion keeps the hint and action set in agreement.

## Evidence

- `src/tui/harness/panes.ts:48` — `settings` pane hint omits add/edit.
- `src/tui/harness/settings-actions.ts:132-155` — settings handlers include `a` add, `E` edit, `d`, `t`, and `m`.