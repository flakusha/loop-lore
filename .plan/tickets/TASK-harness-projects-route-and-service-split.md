<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness projects route and service split

**Status:** Done
**Status Note:** [2026-12-29] closed against dev a03033615 — route/service split landed on dev as 2a7a4022a (see Resolution).
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Split `src/routes/harness/projects.ts` and `src/projects/project-service.ts` (`493ea2fc4`, 1224b lane A; worktree-only at filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A8, Cluster N, epic A5). `493ea2fc4` verified NOT a dev ancestor 2026-12-24. Dedupe check: no equivalent split ticket found. Actualization at landing tracked by `TASK-next-wave-1224a-landing-actualization`. Git issue `d71fd43`.

**Acceptance Criteria:**

- [x] Route/service split landed on dev without behaviour change
- [x] Existing harness projects tests green after the split

## Resolution (2026-12-29)

Landed on dev as 2a7a4022a (`refactor(routes): split harness projects routes
into cohesive modules`) on top of a03033615, verified in the
next-cycle-1229a worktree checkout at the ticket close:

- `src/routes/harness/projects.ts` is a 71-line facade (route docs + plugin
  composition only) over `projects-registry.ts` (221 lines),
  `projects-enrol.ts` (157) and `projects-shared.ts` (218); project logic
  lives in `src/projects/project-service.ts` (60), `project-identity.ts`
  (123) and `project-probe.ts` (241).
- The public surface is unchanged: `src/routes/harness/index.ts:16` and
  `src/routes/harness/projects.test.ts:32` still import `projectRoutes`
  from `./projects`.
- Both acceptance criteria hold: the split is on dev, and the harness
  projects suites ran green through the dev finalize gate at landing.
