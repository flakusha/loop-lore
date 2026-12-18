<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: ast-grep reap is SIGTERM-only and abandoned drained catch (FU-4)

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Caveats:** process lifecycle, partial failure

**Summary:**

The ast-grep child reap path sends SIGTERM only, so a child that ignores SIGTERM is never reaped, and the `drained` catch is abandoned (unawaited), so drain failures vanish silently. Escalate the reap (SIGTERM then SIGKILL after a grace period) and await/handle the drained promise.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (ast-grep reap SIGTERM-only + abandoned `drained` catch, FU-4) citing FOLLOWUPS-research-1216.md S1.

**Acceptance Criteria:**

- [ ] Reap escalates beyond SIGTERM (grace period, then SIGKILL) so a SIGTERM-ignoring child is always reaped
- [ ] `drained` promise awaited or its catch handled (no abandoned floating promise)
- [ ] Regression test: child ignoring SIGTERM is reaped; drain rejection is surfaced/handled
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 21f69c6
