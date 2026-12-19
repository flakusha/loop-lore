<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: ticket-index bulk-bind + normalize chores (under index-split parent)

**Status:** Not Started
**Priority:** medium
**Effort:** Large
**Caveats:** stale state, idempotency, observability

**Summary:**

Chore legs under the existing index-split parent ticket
TASK-SPLIT-TICKET-INDEX-BEFORE-1-0-0 (.plan/tickets/TASK-split-ticket-index-before-1-0-0.md):
bulk-bind the ~886 epic-unbound tickets, normalize the ~4044 format warnings,
and fix the 8 tickets bound to non-existent epics. These are chores under that
parent, not a replacement for it; the parent keeps ownership of the index
split / lazy-generation decision.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 6: "[TICKETED
TASK-SPLIT-TICKET-INDEX-BEFORE-1-0-0 (+ TASK-decide-ticket-index-split-timing)]
Index split/lazy generation; bulk-bind ~886 epic-unbound + normalize ~4044
format warnings [NEEDS-FILING as chores under it]; 8 tickets bound to
non-existent epics [NEEDS-FILING chore] — I+R merged." Interview default Q3a:
file chores as tickets. Counts are scout snapshots and must be re-measured at
start. Evidence in .tmp/intercom/FOLLOWUPS-intercom-1216.md and
.tmp/intercom/FOLLOWUPS-research-1216.md (section 4.25 bulk cleanup).


git issue: 2d333d2

**Acceptance Criteria:**

- [ ] Counts re-measured and recorded first (epic-unbound, format warnings,
  bad-epic-bound); scout numbers (~886 / ~4044 / 8) confirmed or corrected
- [ ] Bulk-bind leg: epic-unbound tickets bound via an idempotent, dry-run-first
  scripted pass; binding rules recorded, no hand edits per ticket
- [ ] Normalize leg: format warnings fixed via a scripted, idempotent pass with
  a dry-run diff summary before applying; warning classes itemized
- [ ] Bad-epic leg: all 8 tickets bound to non-existent epics rebound to a real
  epic or explicitly unbound with a recorded reason, one line per ticket
- [ ] Parent TASK-SPLIT-TICKET-INDEX-BEFORE-1-0-0 referenced as parent in the
  landing note; this ticket does not re-decide the split timing
- [ ] Post-pass plan:sync / plan:validate show the reduced counts with no new
  warnings introduced
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated