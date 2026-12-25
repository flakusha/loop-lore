<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Next wave 1224a landing actualization

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Landing tracker: when the `next-wave-1224a` stack (`493ea2fc4`) lands, flip the impersonation cluster (W1-7) and A7/A8 to their landed states with SHAs.

**Context:**

Filed by the 2026-12-24 plan reconciliation (A14, Cluster L, epic A5). File now, execute at landing after the gapclosing pick; re-read the impersonation tickets/epic before editing (they were reconciled on 1224a already). Git issue `2eeba1c`.

**Acceptance Criteria:**

- [ ] `493ea2fc4` stack landed on dev (verified ancestor)
- [ ] W1-7 impersonation cluster and A7/A8 actualized with SHA evidence
