<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Scoped projects enrol panel

**Status:** Done (landed 4118c57e4)
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

File-as-Done record for the harness Projects panel enrolment display, landed on dev as `4118c57e4` (`feat(harness): show project enrolments in Projects panel`).

**Context:**

Filed by the 2026-12-24 plan reconciliation (W1-2, Cluster P, epic A5 `9c44a29`). Verified dev ancestor 2026-12-24; same 13 files as the unlanded anchor `1cf7a46a9`. No ticket existed for this landed slice. Git issue `be6b20d`.

**Acceptance Criteria:**

- [x] Enrolments visible in the harness Projects panel (landed `4118c57e4`)
- [x] Epic-bound to `epic-scoped-projects-project-worktree-ecosystem`
