<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: tui config menu overlay

**Type:** TASK
**Status:** Not Started
**Priority:** P1
**Effort:** Medium
**Tags:** tui, config-menu, parity
**Caveats:** role filtering parity, validated writes, read-back, no new endpoint

**Summary:** Add a general config page to the TUI over the existing config-menu endpoints.

**Context:** The TUI has no general config page: F7 settings is a launcher only (`src/tui/settings-overlay.ts:5-8`), while the web has `GET/PATCH /api/v1/config-menu` (`src/routes/config-menu.ts:108-199`) with zero TUI/CLI references.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] TUI overlay reads and edits through the existing `GET/PATCH /api/v1/config-menu` endpoints; no new backend route.
- [ ] Role filtering matches the web exactly.
- [ ] Writes are validated with the existing validation and read back after persistence.
- [ ] Targeted tests cover role filtering, validation failure, and read-back.

## Evidence

- `src/tui/settings-overlay.ts:5-8`

git issue: e58e822

- `src/routes/config-menu.ts:108-199`