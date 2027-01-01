<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: gate-debt sweep — coverage-gap baseline + size-allow spread

**Status:** Not Started
**Priority:** medium
**Effort:** Large
**Caveats:** stale state, observability

**Summary:**

Grouped gate debt: (a) the ongoing coverage-gap baseline sweep (sanctioned
raises tracked 1381 to 1387), and (b) the size-allow spread (~150 files with
per-file size allowances noted, splits rated L). One tracking ticket for the
sweep; per-file splits land as their own slices under it, not as 150 tickets.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 6:
"[NEEDS-FILING] Coverage-gap baseline ongoing sweep (1381→1387 sanctioned
raises) + size-allow spread (~150 files, per-file splits L) — I+R grouped
gate debt." Evidence in .tmp/intercom/FOLLOWUPS-intercom-1216.md and
.tmp/intercom/FOLLOWUPS-research-1216.md. Baseline file of record:
scripts/check/test-gaps-baseline.json; raises must stay sanctioned/recorded,
never silent baseline edits. Size allowances are the per-file entries in the
size gate configuration; splitting a file retires its allowance.

**Acceptance Criteria:**


git issue: c652a26

- [ ] Coverage leg: current gap count re-measured and recorded against the
  1381→1387 sanctioned-raise history; every raise since is accounted for
  (new export, sanctioned reason) with no unexplained baseline growth
- [ ] Coverage leg: next sweep slice named (which modules/exports first) and
  baseline diff for that slice stays within the sanctioned-raise process
- [ ] Size leg: current size-allow file count re-measured (~150 expected) and
  grouped into split slices, largest/most-churned first; the L-sized split
  work is explicitly called out, not hidden in the count
- [ ] Each landed split/work slice retires or shrinks its size allowance in
  the same change; no new blanket allowances without a recorded reason
- [ ] Relevant gates (coverage-gaps, size) green or explicitly baselined with
  the residual recorded in this ticket
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated