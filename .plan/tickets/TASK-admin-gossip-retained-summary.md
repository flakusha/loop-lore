<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Admin gossip retained summary

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Re-add the retained `{stored, dropped}` admin gossip summary read-model (singleton last-ingest summary) on the gapclosing gossip seam, surfaced via the admin federation view.

**Context:**

Filed by the 2026-12-24 plan reconciliation (Cluster P, A1; plan D-c). The original implementation (`30939889b`, next-wave F) was dropped during reconcile (`FIXED-reconcile-nextwave-1224a-2026-12-24.md:46-52`) and must NOT be resurrected wholesale. Gapclosing owns the alternate seam shape (`droppedUnknownProject` counter + poll-summary surfacing in `6aa4edcd6`+`852493bd3`, unlanded on `gapclosing-1224`); implementation starts only after that stack lands and must adapt to its summary-returning seam - no pre-dedup `Promise<void>` widening. Git issue `0ebffe1`.

**Acceptance Criteria:**

- [ ] Retained last-summary holder (module singleton + getter, reset hook for tests) adapted to the landed gapclosing seam shape
- [ ] `gossipIngest` wired into `buildAdminFederationView` (option + field, null default) and passed from the federation-usage route
- [ ] Tests: gossip pre-poll null, retention, dropped counts; admin-federation-view surfacing (assertions ported from dropped `30939889b`, stub seam returns adjusted)
- [ ] Dropped `30939889b` federation-jobs/gossip-service split not reintroduced wholesale
