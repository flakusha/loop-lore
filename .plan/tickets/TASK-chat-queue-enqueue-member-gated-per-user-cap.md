<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: chat queue enqueue, member-gated + per-user cap (HWA-3)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** security, authorization, idempotency

**Summary:**

Add chat-surface queue enqueue (HWA-3): only chat members may enqueue, and a per-user cap bounds how many queued turns one user may hold. The policy is settled (PLAN-index-1214g S4.24); this ticket is the build leg that existing status-card work explicitly left out of scope.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-intercom-1216.md and .tmp/intercom/FOLLOWUPS-research-1216.md S1, HWA-3): chat-surface queue enqueue, member-gated with per-user cap, policy settled PLAN S4.24, build open. Existing TASK-harness-web-assistant-status-deeplink records HWA-3 as out of scope pending the operator auth decision; that decision is the settled S4.24 policy this ticket implements. Sources: .tmp/intercom/PLAN-index-1214g.md S4.24, .tmp/intercom/FOLLOWUPS-hier-1216.md S2.

**Acceptance Criteria:**

- [ ] Chat-surface enqueue admits chat members only; non-members are rejected
- [ ] Per-user queued-turn cap is enforced atomically with enqueue (no cap overrun under concurrent requests)
- [ ] Regression tests cover member success, non-member rejection, and cap rejection
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 6086a96
