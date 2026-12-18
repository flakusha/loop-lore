<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: R6 drop-audit comment cleanup (12 sites)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Caveats:** stale state

**Summary:**

Comment-only cleanup: remove or correct the stale drop-audit (R6) comments
at the 12 flagged sites. No behavior change; the comments describe a drop
audit that no longer matches the code they sit on.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 8:
"[NEEDS-FILING] R6 drop-audit comment cleanup (12 sites) — R section 2."
Evidence in .tmp/intercom/FOLLOWUPS-research-1216.md section 2, which
enumerates the sites. Counts are a scout snapshot; re-derive the site list
from code at start.

**Acceptance Criteria:**

- [ ] All 12 sites enumerated from code (file:line list recorded in this
  ticket); scout count confirmed or corrected with the delta explained
- [ ] Each site's comment removed or corrected to match the code it
  annotates; no code lines changed

git issue: 9f2b941

- [ ] Diff is comment-only (verifiable from the landing diff stat)
- [ ] No site silently skipped: any site kept carries a one-line reason
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated