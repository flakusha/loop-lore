<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Windows Python venv error residuals — verify-first

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** stale state, observability, partial failure

**Summary:**

Verify-first leg: confirm whether the gap-fix-wave tree carrying the Windows
Python venv error fixes has landed, and whether the residual errors are still
present on dev. Fix scope is gated on that recorded answer.

**Context:**

Source: .tmp/intercom/FOLLOWUPS-hier-1216.md section 8:
"[NEEDS-FILING] Windows Python venv error residuals (verify gap-fix-wave
tree landed) — R section 10." Evidence in
.tmp/intercom/FOLLOWUPS-research-1216.md section 10. Interview default Q2a:
verify-first shapes. Sibling Windows legs (tree-prefix separator, EOL) live
in section 2 and are not this ticket.

**Acceptance Criteria:**

- [ ] AC1 (verify): gap-fix-wave tree landing status confirmed from code
  evidence on dev (the venv error handling present/absent, file:line
  recorded); residual still present or not, stated explicitly either way

git issue: f40f950

- [ ] Scope gated on AC1: if landed and clean, close as verified with the
  evidence recorded; if residual remains, the remaining error sites are
  enumerated from code before any fix is written
- [ ] If a fix proceeds: Windows-path venv error covered by a test or a
  recorded manual-drive note (CI cannot drive a real Windows venv here)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated