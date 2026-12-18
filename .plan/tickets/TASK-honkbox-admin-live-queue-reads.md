<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox admin live queue reads

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

M10 from `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md`: bridge
honkbox's live `GET /v1/queue` snapshot, `/v1/status/warnings` and `/v1/memory`
reads into the existing scrubbed admin status view. Today the status view
shows only cached capability knobs (`honkbox-status.ts:5-13,125-186`). A
`/metrics` forwarder is explicitly deferred (YAGNI until a scrape need is
named).

**Context:**

Sibling of M11 (frontend rendering of fit/catalog payloads), filed separately
per the consolidated plan. No honkbox-side work required; all three reads
already exist server-side.

**Acceptance Criteria:**

- [ ] Admin status view shows live queue counts, warnings and memory from
      honkbox, scrubbed like the existing status fields.
- [ ] Panel queue counts match `GET /v1/queue`.
- [ ] Unreachable honkbox degrades to the cached view with a named reason;
      tests passing; documentation updated.
