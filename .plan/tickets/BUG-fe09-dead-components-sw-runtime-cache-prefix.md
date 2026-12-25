<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: dead `/components/` service-worker runtime-cache prefix

**Status:** Done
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

// hint: Structural and logic conflict. Both design and behavior differ.
**Resolution (2026-12-19):** The dead prefix is gone: `RUNTIME_CACHE_PREFIXES` is now `["/css/", "/img/", "/locales/"]` (`src/frontend/pwa/sw-strategy.ts:132`), and the regression tests pin both the classifier and the list (`src/frontend/pwa/sw-strategy.test.ts:44-49`, `:166-167`). Targeted run: `bun test src/frontend/pwa/sw-strategy.test.ts` (part of a 66 pass / 0 fail three-file run).

**Acceptance Criteria:**

- [x] No runtime-cache rule remains for the unmatched `/components/` prefix
  (rule removed; the prefix list is `/css/`, `/img/`, `/locales/`)
- [x] Service-worker behavior otherwise unchanged (precache + remaining
  runtime rules still apply; covered by existing SW tests)
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated (no user-facing docs change; the test names the removal)

git issue: ef337b3
