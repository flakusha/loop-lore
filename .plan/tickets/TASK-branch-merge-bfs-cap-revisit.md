<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: branch-merge BFS 2000-node cap revisit

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Caveats:** performance, stale state, observability

**Summary:**

Revisit the 2000-node cap on the branch-merge BFS traversal: measure whether
real graphs hit the cap (and what happens when they do — truncation, error,
or silent partial merge), then raise, paginate, or keep the cap on evidence.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 8:
"[NEEDS-FILING] Prompt-section pattern cache (benchmark first; PLAN-extend #17) +
branch-merge BFS 2000-node cap revisit (extend #8 second clause) —
I other." Evidence in .tmp/intercom/FOLLOWUPS-intercom-1216.md (PLAN-extend #8)
and .tmp/intercom/PLAN-extend-1214g.md. Interview default Q5a: uncapped
scope for the revisit — the cap decision itself must be evidence-based, not
assumed either way.

**Acceptance Criteria:**

- [ ] Cap located in code (file:line recorded) with its current failure mode
  named: what a caller gets when traversal exceeds 2000 nodes

git issue: 69e7044

- [ ] Real graph sizes measured (largest branch-merge graphs in practice);
  headroom against the cap recorded, not guessed
- [ ] Decision recorded: raise the cap (to what, why), paginate/stream, or
  keep 2000 (with the measured headroom as justification)
- [ ] If changed: cap behavior covered by a regression test at the boundary,
  and the failure mode above the cap is explicit (never silent truncation)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated