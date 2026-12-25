<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Scoped projects operator decisions

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Record the outstanding scoped-projects operator decisions D1/D2/D5 + M2/M3/M4/M6/M7 so P3-P5 phases are unblocked by explicit choices, not defaults.

**Context:**

Filed by the 2026-12-24 plan reconciliation (Cluster P, A6). Decision items are the merged operator decisions in `.tmp/intercom/PLAN-assistant-harness-project-worktree-ecosystem-2026-12-23.md` section 3 (lines 53-68): M2 signing policy (line 60), M3 gallery ownership model (line 61), M4 trust model for contributor machines (line 62), M6 token/artifact lifetimes (line 64), M7 assistant auto-provisioning (line 65), plus fragment-A D1/D2/D5 folded into M4/M5/M2 respectively. Also absorbs the deferred NULL-row binding policy from the epic (no llri driver exists at filing; plan D-h). Stays Not Started until the operator decides each item. Git issue `51ccd3b`.

**Acceptance Criteria:**

- [ ] Each of D1, D2, D5, M2, M3, M4, M6, M7 recorded as decided (choice + rationale + date) or explicitly deferred with a named owner
- [ ] NULL-row enrolment binding policy disposition recorded (defer-vs-define) alongside the credential-NULL prune behaviour
- [ ] Decisions cross-linked from `epic-scoped-projects-project-worktree-ecosystem` P3-P5 gates without flipping any phase status by implication
