<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness projects route and service split

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Split `src/routes/harness/projects.ts` and `src/projects/project-service.ts` (`493ea2fc4`, 1224b lane A; worktree-only at filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A8, Cluster N, epic A5). `493ea2fc4` verified NOT a dev ancestor 2026-12-24. Dedupe check: no equivalent split ticket found. Actualization at landing tracked by `TASK-next-wave-1224a-landing-actualization`. Git issue `d71fd43`.

**Acceptance Criteria:**

- [ ] Route/service split landed on dev without behaviour change
- [ ] Existing harness projects tests green after the split
