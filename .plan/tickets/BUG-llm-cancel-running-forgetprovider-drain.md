<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: LLM cancel-running does not stop req.run() + forgetProvider drain guard (FU-4/FU-5)

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, parallelism, idempotency, lock/unlock lifecycle, observability

**Summary:**

Grouped LLM lifecycle pair. FU-4: cancel of a running request does not stop
`req.run()` — the underlying run continues after cancel is accepted. FU-5:
`forgetProvider` lacks a drain guard — a provider can be forgotten/dropped
while calls are still in flight against it.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 8:
"[NEEDS-FILING] LLM FU-4 cancel-running + FU-5 forgetProvider drain —
R section 5." Evidence in .tmp/intercom/FOLLOWUPS-research-1216.md
section 5 (remaining-followups LLM batch). Distinct from the R section 1
`ast-grep` FU-4/FU-5 harness legs (reap/abandoned-catch) — same labels,
different subsystem; this ticket is the LLM provider leg only.

**Acceptance Criteria:**

- [ ] FU-4 leg: cancelling a running request stops `req.run()` (abort signal
  honored by the run, terminal state recorded); regression test proves no

git issue: dea4dcb

  further provider work lands after cancel resolves
- [ ] FU-4 leg: cancel is idempotent — double-cancel and cancel-after-complete
  behave sanely (no throw, no state corruption), covered by test
- [ ] FU-5 leg: `forgetProvider` drains or refuses while calls are in flight
  (in-flight calls complete on the old provider or fail with a named error,
  never silently); regression test for forget-during-call
- [ ] FU-5 leg: after drain, the provider is actually gone (no leaked
  registry entry), covered by test
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated