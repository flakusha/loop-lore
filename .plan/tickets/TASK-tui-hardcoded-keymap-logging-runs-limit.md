<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: TUI hardcoded keymap logging runs limit

**Type:** TASK
**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-terminal-ui
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** tui, keybinds, logging, config-surface
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Decide which TUI-only hardcoded values become configurable and which are explicitly declared fixed: global keybinds (incl. reserved F4), logger level/path/console mode, and the harness runs history limit. Record each decision in the config-surface manifest; no new config namespace is implied.

**Context:** `src/tui/app-keys.ts` binds Esc/Ctrl+C/q, F1/F2/F3/F5/F6, Ctrl+L, Tab and sidebar keys directly; F4 is reserved by a comment for `TASK-harness-topic-tui-surface` with no handler. `createTUIApp()` hardcodes `createLogger({ level: "warn", console: false, jsonlPath: tuiLogPath() })` at `<instanceDir>/logs/tui.jsonl`. `src/tui/harness/index.ts` hardcodes `RUN_LIMIT = 25`. Only `tui.enabled`, `tui.sessionToken` and `tui.sendTimeoutMs` are read from config; layout constants (`CHAT_WIDTH_SHARE = 0.7`, sidebar widths) are also hardcoded but are not part of this ticket beyond classification.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Each of keybinds, F4 reservation, log level, log path, console mode and runs limit has a manifest disposition (`supported` with a named existing config key, or `fixed`/`not_applicable` with reason and owner).
- [ ] If a value becomes configurable, it uses the existing `tui` config section and validation pattern; a targeted test pins the read path and its default, and the UI shows no control that cannot be honored.
- [ ] Any new keybinding scheme preserves the current default bindings and keeps F4 reserved for `TASK-harness-topic-tui-surface` until that ticket lands.
- [ ] Any log-path change keeps logs inside the instance directory and never accepts a caller-supplied path from a network surface.
- [ ] `RUN_LIMIT` is either a documented fixed ceiling or a validated config key with a bounded positive default.

git issue: 52ef483

- [ ] No secret value is written into the log or manifest.

## Evidence

- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:19` (global keybinds and F4 reservation), `:30-34` (TUI config keys actually read), `:40-50` (parity table), `:90-93` (hardcoded logger, keybinds and runs limit).
- `src/tui/app-keys.ts`, `src/tui/app.ts` (`createTUIApp`, `tuiLogPath`, `CHAT_WIDTH_SHARE`), `src/tui/harness/index.ts` (`RUN_LIMIT`), `packages/core/src/config/sections/tui.ts`.

## Related

- `TASK-harness-topic-tui-surface.md` (Not Started; owns F4), `TASK-config-surface-manifest-and-drift-gate.md`, `TASK-config-parity-secret-non-exposure.md`.
- `BUG-async-spill-and-tui-logs-are-cwd-relative-so-local-instances.md` (Done; instance-dir logging precedent).

## Non-goals

- No implementation of F4 topic filtering, no renderer rewrite, no new keymap UI in this batch.
- No layout-constant tuning beyond classification.