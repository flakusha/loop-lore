<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: TUI harness panes settings hint

**Type:** TASK
**Status:** Done
**Resolution:** Premise corrected (see Resolution / Verification below): no `a`/`E` handlers exist; hint now lists the real implemented keys. Verified 2026-12-20 in tree/next-wave-1220d (Lane B + closeout).
**Priority:** P2
**Effort:** Small
**Tags:** tui, harness, ux
**Caveats:** Keep the hint in agreement with actual key handlers; do not add new actions.

**Summary:** The TUI harness settings hint omits implemented add/edit keys.

**Context:** The settings pane hint advertises only a subset of settings controls. The settings action handler implements add (`a`) and edit (`E`) alongside delete (`d`), toggle (`t`), and metrics (`m`). Update the hint to list all implemented settings keys and keep a regression assertion tying the hint to the action set.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [x] TUI harness pane hint lists implemented keys and an assertion keeps the hint and action set in agreement.

## Evidence

- `src/tui/harness/panes.ts:48` — `settings` pane hint omits add/edit.
- `src/tui/harness/settings-actions.ts:132-155` — settings handlers include `a` add, `E` edit, `d`, `t`, and `m`.

## Resolution / Verification (2026-12-20, Lane B + closeout)

Premise corrected: no `a` (add) or `E` (edit) handlers exist in `settings-actions.ts` — `handleInput` consumes only `d` (`src/tui/harness/settings-actions.ts:100`), `t` (`:105`), and `m` (`:110`), plus `y` while a delete confirm is armed (`:96`). Real settings keys are `e`/`space`/`s` (`src/tui/harness/index.ts:494`/`500`/`506`), `r` (`src/tui/harness/harness-settings.ts:107`), `d`/`t`/`m` (above), and `Tab` pane cycling. No new actions were added (per Caveats). Hint fixed at `src/tui/harness/panes.ts:48` to list `[e] [r] [space] [d] [t] [m] [s] [Tab]`, guarded by `src/tui/harness/panes.test.ts` (3/3 pass: exact hint key set, behavioral probe of `settings-actions.ts` consumers, inline-hint cross-check).