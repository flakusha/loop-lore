<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: W05/W06 residuals — grants picker bound, non-en locale wording

**Status:** Not Started
**Status Note:** [2026-12-29] rescoped against dev a03033615 — the picker leg is DONE (see Resolution); only the locale-wording leg remains open.
**Priority:** medium
**Effort:** Small
**Caveats:** i18n, authorization, pagination

**Summary:**

Grouped residuals from the web-features W05/W06 slices (one BUG covering
both legs; the sources do not clearly separate them into independent
defects):

- ~~The grants picker is silently bounded to the first 100 users, so users
  beyond that page cannot be selected/granted.~~ DONE — shipped as a paged/searched picker (`src/frontend/alpine/admin-worktree-grants.ts:121-163`, `GET /admin/users?page&pageSize&q`), verified on dev a03033615.
- Non-en locale wording on the W05/W06 surfaces needs a wording pass
  (untranslated or awkward strings). — REMAINS OPEN

**Context:**

Evidence: I frontend residuals for the W05/W06 web-features slices.
Sources: .tmp/intercom/FOLLOWUPS-hier-1216.md §3 (W05/W06 row),
.tmp/intercom/FOLLOWUPS-intercom-1216.md (frontend residuals). Landing of
the base W05/W06 slices is tracked in hier §0; this ticket covers only the
residual defects.

**Acceptance Criteria:**

git issue: a050f8c


- [x] Picker leg: the grants picker is no longer silently limited to the
  first 100 users (server-side search and/or cursor pagination reaches
  users beyond the first page) — DONE, see Resolution
- [ ] Locale leg: W05/W06 surface strings are reviewed and corrected in all
  shipped non-en locales (no leftover untranslated/awkward wording)
- [x] Implementation complete (picker leg; locale leg open)
- [ ] Tests passing
- [ ] Documentation updated


## Resolution (picker leg — 2026-12-29)

Verified on dev a03033615: the picker leg is DONE. The grants picker now
queries `GET /api/v1/admin/users?page=&pageSize=100&q=` with page and
search state (`src/frontend/alpine/admin-worktree-grants.ts:121-163`), so
users beyond the first 100 are reachable via server-side search and
pagination; a selection from another page/search is preserved even when it
is not in the current `<select>` (`:143-156`).

The locale-wording leg is NOT addressed and remains the open scope of this
ticket; it is the only unchecked acceptance item.