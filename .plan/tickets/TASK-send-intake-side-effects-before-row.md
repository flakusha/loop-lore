<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Send intake side effects before row

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-frontend-notifications
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Move send-intake side effects after the row insert; backoff reset post-insert (1224b lane D at filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A11, Cluster N). Dedupe check: no equivalent send-intake ordering ticket found (existing send-intake tickets cover age-gate/turn gates, not side-effect ordering). Epic-bound to `epic-frontend-notifications` per plan partial-cover note. Git issue `0cfceda`.

**Acceptance Criteria:**

- [ ] No send-intake side effects fire before the message row is inserted
- [ ] Backoff reset happens post-insert; failure paths covered by tests
