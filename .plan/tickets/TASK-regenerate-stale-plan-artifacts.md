<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: regenerate stale plan artifacts (epics-index + interconnect)

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** stale state, observability

**Summary:**

Regenerate the stale generated plan artifacts. The epics-index and interconnect
artifacts are stale (recurred in the reconcile worktree) and need a fresh
regeneration pass so plan gates read current data. Chore only: no hand edits
to generated content.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 6 (Gates / dev-debt /
plan hygiene): "Regenerate stale generated plan artifacts (epics-index +
interconnect stale; recurred in recon worktree) — I+R (chore)". Evidence in
.tmp/intercom/FOLLOWUPS-intercom-1216.md and
.tmp/intercom/FOLLOWUPS-research-1216.md. Generated artifacts are regenerated
via the repo plan commands (`bun run plan:artifacts` / `giwt plan links --write`
as applicable), never edited by hand.

**Acceptance Criteria:**

- [ ] Staleness re-confirmed first (which artifacts, which gates complain);

git issue: 6a45819

  counts/commands recorded in this ticket before regenerating
- [ ] Epics-index and interconnect artifacts regenerated with the repo's
  plan commands; no hand-edited generated content
- [ ] Relevant plan freshness/validate gates pass after regeneration
- [ ] No tracked-file churn beyond what regeneration legitimately produces;
  any tracked diff is itemized in the landing note
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated