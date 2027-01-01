<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: harness GUI rework slices 1-5 (status, browser, run hub, queue tree, usage)

**Status:** Not Started
**Priority:** medium
**Effort:** Large
**Caveats:** stale state, verification owed

**Summary:**

Rework the harness GUI surface in five slices: a harness status line, a model/profile browser, a run hub, a queue/session tree, and canonical usage rows. This ticket is filed with a precondition: before any slice work, confirm the landing/disposition of harness-GUI commits `b3ae4f1eb` and `1a42a38fc` (worktree absent on dev checkout, no landing record found), and record that disposition here; slices already landed fold out of scope instead of being rebuilt.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (H1 harness GUI rework slices 1-5) and S0 (confirm landing/disposition of commits `b3ae4f1eb`+`1a42a38fc`; PLAN S6 H1 slices 1-5; no harness-gui ticket existed). Sources: FOLLOWUPS-intercom-1216.md (I harness) + FOLLOWUPS-research-1216.md (R S1), merged in FOLLOWUPS-hier-1216.md.

**Acceptance Criteria:**

- [ ] Precondition: landing/disposition of commits `b3ae4f1eb` and `1a42a38fc` confirmed and recorded in this ticket before slice work begins; any slice already landed is marked done here, not rebuilt
- [ ] Slice 1: harness status line visible in the GUI (live state at a glance)
- [ ] Slice 2: model/profile browser (browse and select model/profile from the GUI)
- [ ] Slice 3: run hub (list/inspect recent harness runs from the GUI)
- [ ] Slice 4: queue/session tree (nested queue and session structure)
- [ ] Slice 5: usage rows (canonical usage surfaced per run/row)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 290d37b
