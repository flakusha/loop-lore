<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: dead `/components/` service-worker runtime-cache prefix

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Caveats:** stale state, offline behavior

**Summary:**

The service worker configures a runtime-cache rule for a `/components/` URL
prefix that matches nothing the app serves, so the rule is dead weight: it
never hits, and it misleads anyone auditing the offline/cache surface.
Remove the dead rule (or correct the prefix if a real route exists) without
changing precache or other runtime-cache behavior.

**Context:**

Evidence: FE-09 in the frontend audit batch — the `/components/`
runtime-cache prefix in the service worker matches no served route.
Sources: .tmp/intercom/FOLLOWUPS-hier-1216.md §3 (FE-09 row),
.tmp/intercom/FOLLOWUPS-research-1216.md §6 (R §6).

**Acceptance Criteria:**

- [ ] No runtime-cache rule remains for the unmatched `/components/` prefix
  (rule removed, or prefix corrected to a route the app actually serves)
- [ ] Service-worker behavior otherwise unchanged (precache + remaining

git issue: ef337b3

  runtime rules still apply; covered by existing SW tests)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated