<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: W05/W06 residuals — grants picker bound, non-en locale wording

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** i18n, authorization, pagination

**Summary:**

Grouped residuals from the web-features W05/W06 slices (one BUG covering
both legs; the sources do not clearly separate them into independent
defects):

- The grants picker is silently bounded to the first 100 users, so users
  beyond that page cannot be selected/granted.
- Non-en locale wording on the W05/W06 surfaces needs a wording pass
  (untranslated or awkward strings).

**Context:**

Evidence: I frontend residuals for the W05/W06 web-features slices.
Sources: .tmp/intercom/FOLLOWUPS-hier-1216.md §3 (W05/W06 row),
.tmp/intercom/FOLLOWUPS-intercom-1216.md (frontend residuals). Landing of
the base W05/W06 slices is tracked in hier §0; this ticket covers only the
residual defects.

**Acceptance Criteria:**

git issue: a050f8c


- [ ] Picker leg: the grants picker is no longer silently limited to the
  first 100 users (server-side search and/or cursor pagination reaches
  users beyond the first page)
- [ ] Locale leg: W05/W06 surface strings are reviewed and corrected in all
  shipped non-en locales (no leftover untranslated/awkward wording)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated