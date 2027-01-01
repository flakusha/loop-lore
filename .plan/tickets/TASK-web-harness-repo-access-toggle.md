<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: web harness repo access toggle

**Type:** TASK
**Status:** In Progress
**Priority:** P1
**Effort:** Small
**Tags:** web, harness, settings, admin
**Caveats:** dangerous setting default off, confirmation modal required, existing route only

**Summary:** Add a writable repo-access toggle to the web admin harness panel using the existing settings route.

**Context:** The web admin panel shows repo-access status read-only: `harnessRepoAccessEnabled` is documented as "read-only mirror … never writable here" (`src/frontend/alpine/admin-harness-settings.ts:70-71`, panel `src/components/harness/admin-harness-panel.html:266-277`), while `PUT /api/v1/harness/settings` already accepts `repoAccessEnabled` (`src/routes/harness/index.ts:250,281`) and the TUI can flip it (`src/tui/harness/settings-actions.ts:81-84`).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Web admin panel exposes a repo-access toggle reusing `PUT /api/v1/harness/settings`; no new endpoint.
- [ ] Flipping the toggle requires a dangerous-action confirmation modal; default is off.
- [ ] Displayed status reflects the persisted value after write; role gating is unchanged.
- [ ] Targeted tests cover toggle payload, confirm/cancel, and read-back.

## Evidence

- `src/frontend/alpine/admin-harness-settings.ts:70-71`

git issue: eb6964f

- `src/components/harness/admin-harness-panel.html:266-277`
- `src/routes/harness/index.ts:250,281`
- `src/tui/harness/settings-actions.ts:81-84`

## Status Note

The TUI-side precedent now requires explicit y/n confirmation before enabling DANGEROUS repo access (`731621375`, `src/tui/harness/settings-actions.ts`); the web admin toggle remains unshipped, so this ticket stays In Progress.