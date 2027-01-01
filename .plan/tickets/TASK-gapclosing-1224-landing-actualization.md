<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Gapclosing 1224 landing actualization

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Landing tracker: when the `gapclosing-1224` stack (`852493bd3`) lands, flip A3/A4 (`TASK-instance-project-prune-federation-off`, `TASK-unknown-project-gossip-drop-counter`) to Done with landing SHAs.

**Context:**

Filed by the 2026-12-24 plan reconciliation (A13, Cluster L, epic A5). File now, execute at landing: gapclosing lands first. Implementation waits for the gapclosing pick; do not resurrect dropped `30939889b` (plan D-c). Git issue `b01e61e`.

**Acceptance Criteria:**

- [ ] `852493bd3` stack landed on dev (verified ancestor)
- [ ] A3/A4 flipped to Done (landed <sha>) with SHA evidence
