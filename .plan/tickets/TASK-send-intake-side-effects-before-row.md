<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Send intake side effects before row

**Status:** Done
**Status Note:** [2026-12-29] closed against dev a03033615 — backoff reset moved to the storage phase post-insert (see Resolution).
**Priority:** Medium
**Effort:** Small
**Epic:** epic-frontend-notifications
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Move send-intake side effects after the row insert; backoff reset post-insert (1224b lane D at filing).

**Context:**

Filed by the 2026-12-24 plan reconciliation (A11, Cluster N). Dedupe check: no equivalent send-intake ordering ticket found (existing send-intake tickets cover age-gate/turn gates, not side-effect ordering). Epic-bound to `epic-frontend-notifications` per plan partial-cover note. Git issue `0cfceda`.

**Acceptance Criteria:**

- [x] No send-intake side effects fire before the message row is inserted
- [x] Backoff reset happens post-insert; failure paths covered by tests


## Resolution

Verified on dev a03033615. The proactive-messaging backoff reset moved to
the storage phase: `send-message.ts` inserts the row first
(`insertUserMessageRow`, `src/routes/messages/send-message.ts:130`) and
resets the backoff only afterwards (`send-message.ts:156-162`). The intake
phase documents the ordering contract inline —
`src/routes/messages/send-intake.ts:204-208` explains that resetting before
the insert let a rejected insert (foreign parentId → 403, swipe exhaustion →
503) clear the anti-spam backoff with no message row, and `:215-218` records
the one deliberate pre-insert side effect (GM tool `handled: true` returns
without a row by design). Failure paths are covered by
`src/routes/messages/send-message.test.ts`.
