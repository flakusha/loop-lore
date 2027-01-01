<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: tui harness profile add edit

**Type:** TASK
**Status:** In Progress
**Priority:** P1
**Effort:** Medium
**Tags:** tui, harness, profiles, parity
**Caveats:** existing routes only, role gating parity, validated writes, read-back

**Summary:** Let TUI harness settings add and edit profiles, matching the web CRUD surface.

**Context:** TUI harness settings can only delete (`d`), toggle enabled (`t`) and scrape metrics (`m`) (`src/tui/harness/settings-actions.ts:92-116`); the web can add/edit profiles (`src/frontend/alpine/admin-harness-profile-crud.ts:144-230`, route `src/routes/harness/settings-profiles.ts:64-95`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] TUI harness settings can add and edit profiles by reusing the existing harness settings routes and validators; no new backend endpoint.
- [ ] Role gating matches the web admin panel.
- [ ] Writes are validated and read back; existing delete, toggle, and scrape actions remain unchanged.
- [ ] Targeted tests cover add/edit and validation rejection paths.

## Evidence

- `src/tui/harness/settings-actions.ts:92-116`

git issue: 24feeac

- `src/frontend/alpine/admin-harness-profile-crud.ts:144-230`
- `src/routes/harness/settings-profiles.ts:64-95`