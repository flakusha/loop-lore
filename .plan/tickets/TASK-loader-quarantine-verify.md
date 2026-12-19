<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: loader quarantine — verify-first (exists on dev?)

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** security, stale state, observability

**Summary:**

Verify-first: confirm whether a loader quarantine exists on dev at all.
The research scout flagged "loader quarantine on dev missing?" as an open
question; scope (build the quarantine vs close as already-present) is gated
on that recorded evidence.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 8:
"[NEEDS-FILING] Cache/memory residuals: loader quarantine on dev missing?
(R section 5, verify), config?? fallback removal, dist-prune [OPERATOR D4] —
R section 5." Evidence in .tmp/intercom/FOLLOWUPS-research-1216.md section 5.
Interview default Q2a: verify-first shapes. Only the loader-quarantine leg is
filed here; the config-fallback and dist-prune siblings stay out of scope.

**Acceptance Criteria:**

- [ ] AC1 (verify): loader quarantine presence on dev confirmed or refuted
  with code evidence (grep/file:line for the quarantine mechanism, or the

git issue: 3ef9c00

  searches that came up empty), recorded in this ticket
- [ ] Scope gated on AC1: if quarantine exists, this ticket closes as
  verified-present (or amends the specific missing leg, named); if absent,
  the implementation scope is written from the AC1 evidence before coding
- [ ] No quarantine code lands in the same step as the verification finding
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated