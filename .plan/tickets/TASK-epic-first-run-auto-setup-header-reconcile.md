<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: epic-first-run-auto-setup header/premises reconcile (XS bookkeeping)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Caveats:** stale state, observability

**Summary:**

XS bookkeeping: reconcile the stale header/premises of
`.plan/epics/epic-first-run-auto-setup.md` against shipped code. The epic's
boot-readiness line is unverified and must be verified before any premise
text that depends on it is rewritten.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 6:
"[NEEDS-FILING] epic-first-run-auto-setup stale header/premises (XS
bookkeeping; boot-readiness line unverified) — R section 10." Evidence in
.tmp/intercom/FOLLOWUPS-research-1216.md section 10. Related shipped work to
check against: TASK-boot-readiness-summary-off-capabilities-log-line-at-ready-tr.md
(Done) and the readiness emission in src/server/start.ts; epic header drift of
the same family is noted in TASK-epic-release-1-0-0.md. Bookkeeping only: no
behavior change.

**Acceptance Criteria:**


git issue: e8594e8

- [ ] AC1 (verify-first): the epic's boot-readiness line is verified against
  code — does the ready=true readiness summary line exist and fire as the
  epic claims? Evidence (file:line) recorded in this ticket either way
- [ ] Stale header/premises corrected to match verified code state; every
  changed claim cites its code evidence
- [ ] If AC1 finds the readiness line missing or different, the epic text says
  so explicitly instead of repeating the unverified claim
- [ ] No scope creep: epic bookkeeping only, no new setup features filed here
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated