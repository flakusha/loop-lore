<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: TUI projects pane revoke

**Status:** Done (landed 46352e1d8, c9cc43a3d, f624c565d)
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

File-as-Done record for the TUI projects pane revoke slice, citing only dev-verified SHAs `46352e1d8` + `c9cc43a3d` + `f624c565d`.

**Context:**

Filed by the 2026-12-24 plan reconciliation (W1-3, Cluster P, epic A5 `9c44a29`). All three SHAs verified dev ancestors 2026-12-24; the alternatively-cited `f58f6c0a8` is NOT a dev ancestor and is not cited as landing evidence (plan D-b). No ticket existed for this slice. Git issue `940810b`.

**Acceptance Criteria:**

- [x] TUI projects pane revoke landed on dev (`46352e1d8` + `c9cc43a3d` + `f624c565d`)
- [x] Epic-bound to `epic-scoped-projects-project-worktree-ecosystem`
