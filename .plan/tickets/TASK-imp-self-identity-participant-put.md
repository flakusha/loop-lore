<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Imp self identity participant PUT

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-impersonation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Participant-self persona PUT for impersonation self-identity (`7e814c0e4`, worktree-only at filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A9, Cluster N). `7e814c0e4` verified NOT a dev ancestor 2026-12-24. Dedupe check: no participant-self PUT ticket found. Stays open until the owning branch lands (plan W1-7 operator directive). Git issue `1eaf56b`.

**Acceptance Criteria:**

- [ ] Participant-self PUT available on dev after the owning branch lands
- [ ] Authorization/self-only scoping covered by tests
