<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Plan validate format debt 9 tickets

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Tracker for `plan validate` format debt: 23 format errors across 9 tickets, plus 3 links errors, to repair in the Wave 4 lane (execution is Lane C, not this filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A16, Cluster X, unbound tracker per plan). Defect class per plan D-g is missing Summary/Context/Acceptance Criteria sections (not only Caveats). Baseline at filing: format 23 pre-existing + links 3 pre-existing. Git issue `53c9fdc`.

**Acceptance Criteria:**

- [ ] All 9 format-debt tickets carry Summary/Context/Acceptance Criteria (repaired from bodies/history, not invented)
- [ ] Scoped `plan validate --gates format,links` clean on the repaired set
