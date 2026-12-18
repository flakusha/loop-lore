<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Theme-4 phone-viewport e2e re-run + Theme-6 timed scoped-finalize measurement

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** observability, stale state

**Summary:**

Verification owed, grouped: re-run the Theme-4 phone-viewport e2e, and take
the Theme-6 timed scoped-finalize measurement. Both were recorded as owed
verification (B11/B12) without a recorded result; this ticket closes them by
running and recording, not by new feature work.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 6:
"[NEEDS-FILING] Theme-4 phone-viewport e2e re-run + Theme-6 timed
scoped-finalize measurement (verification owed) — R section 10 (B11/B12)."
Evidence in .tmp/intercom/FOLLOWUPS-research-1216.md section 10. Related
Theme-4 mobile-outbox e2e history exists in prior intercom notes; the
phone-viewport leg specifically is the owed re-run.

**Acceptance Criteria:**

- [ ] Theme-4 leg: phone-viewport e2e re-run; pass/fail, runtime, and any
  flake observed are recorded with the exact command used

git issue: 4e5bf62

- [ ] Theme-6 leg: timed scoped-finalize measurement taken and recorded
  (wall time, scope, command); compared against any prior baseline if one
  exists, otherwise recorded as the new baseline
- [ ] Failures are triaged as real defect vs flake with evidence; real defects
  get their own ticket filed and linked, not fixed silently here
- [ ] Results recorded in this ticket (or its landing note) so B11/B12 can be
  closed as verified
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated