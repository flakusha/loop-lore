<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Owner-scoped harness permission decide and list surface

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The harness permission queue now carries each parked ask's owner (thread id + user id) and PermissionQueue.resolve re-checks who decides: an admin may decide any ask, a non-admin only an ask their own thread produced (typed not_owner failure, HTTP 403). The list/approve/deny routes and the SSE jobs stream admit any authenticated caller and scope non-admins to their own asks; admins still see and decide every ask. Escalation routes stay admin-gated.

Shipped: an owner-scoped decide + list surface for non-admin threads (listPending filtered by owner, the owner decides their own ask) plus an owner-filtered SSE jobs stream; the admin surface is unchanged.

Caveats:

- TOCTOU: ownership is re-checked inside resolve at decision time, never from a caller-presented claim.
- security: relaxing the route guard without the resolve-side owner check would be a cross-principal decide hole; the check must stay in the queue.
- authorization: the SSE jobs stream admits any authenticated caller, but owner-filters non-admin `jobs` frames; `run` frames stay admin-only because exec-log records carry no owner id; the escalation routes stay admin-gated.
- parallelism: the queue is per-process; a decision races the harness withdrawing the ask, which withdrawProfile already handles per profile+thread.
- observability: a not_owner refusal must be logged with the ask id and the refused decider.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Any authenticated caller reaches the list/approve/deny surface; unauthenticated callers are refused.
- [x] A non-admin lists only their own parked asks; an admin still lists every ask.
- [x] A non-admin decides only their own ask; a foreign decision reads a typed 403 from `PermissionQueue.resolve()`, the sole owner check.
- [x] Route tests cover non-admin own list/decide, foreign 403, and the unchanged admin path.
- [x] A `not_owner` refusal is logged at the response-mapping site with the ask id, refusing decider, and code.
- [x] An authenticated non-admin tails only their own jobs in the SSE stream; an admin tails all; unauthenticated callers are refused.
- [x] Exec-log `run` frames stay admin-only (records carry no owner id); non-admins receive none after a post-connect dispatch.
- [ ] Full `bun run check` (this lane runs targeted tests and gates only).
