<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Owner-scoped harness permission decide and list surface

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The harness permission queue now carries each parked ask's owner (thread id + user id) and PermissionQueue.resolve re-checks who decides: an admin may decide any ask, a non-admin only an ask their own thread produced (typed not_owner failure, HTTP 403). The routes are still requirePermission("admin.system") on list/approve/deny and on the SSE jobs stream, so a NON-admin thread's parked ask is currently only decidable by an admin - the thread's own turn blocks until an admin acts, and listPending() returns every principal's asks unfiltered (profile, tool, raw params, cwd) with no owner label.

Follow-up: expose an owner-scoped decide + list surface for non-admin threads (filter listPending by owner, allow the owner to decide their own ask), keeping the admin surface unchanged.

Caveats:

- TOCTOU: ownership is re-checked inside resolve at decision time, never from a caller-presented claim.
- security: relaxing the route guard without the resolve-side owner check would be a cross-principal decide hole; the check must stay in the queue.
- authorization: the SSE jobs stream and the escalation routes stay admin-gated.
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
- [ ] Full `bun run check` (this lane runs targeted tests and gates only).
