<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Account-scoped settings persistence

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-frontend-settings

**Summary:** Make the settings page persist theme/locale and other preferences to the authenticated account instead of only device-local storage.

**Context:** Server-side support already existed (`src/validation/schemas/settings.ts:26-52` allowlist, `src/routes/settings.ts:139-157` merge, `src/routes/users/me.ts:123-172` PATCH); only the UI write/read path was missing. Implemented in the `promotion-1204` worktree: `src/frontend/alpine/settings/api.ts` branches on `__USER_ID` and PATCHes `/api/v1/users/me/settings` for authenticated sessions, `general.ts` hydrates string/boolean/number values with `typeof` checks (empty string and `false` now count) and applies the theme, while anonymous sessions keep device-local keys. Below-cut item from the promotion packet, implemented anyway.

**Acceptance Criteria:**

- [ ] An authenticated session round-trips a patched setting through GET hydration, including `""` and `false`.
- [ ] An anonymous session writes device-local keys and makes no account/i18n PATCH calls.
- [ ] Unknown or invalid theme ids no longer abort the whole save.

**Caveats:** Stale state (`localStorage` remains an app-boot device cache owned by `src/frontend/app.ts` / `ui.ts` — other pages can render the cached theme until the settings page hydrates); authorization (account rows resolved server-side); partial failure (offline save keeps the local cache).
