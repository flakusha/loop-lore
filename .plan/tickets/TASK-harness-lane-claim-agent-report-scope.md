<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Lane-claim surface over harness reports (agent:report)

**Status:** Blocked

**Priority:** Medium

**Effort:** Medium

**Epic:** epic-harness-integration

**Caveats:** BLOCKED on operator decision: add an `agent:report` scope to the agent API (audit §3.12, doc S-05) — naming, expiry, and whether claims are advisory or gating are the operator's call; do not build before it lands.

**Summary:**

Expose lane claims (who owns what, under `.tmp/intercom` today) through lolo's reports/agent-API surface so lolo-driven agents get the same collision avoidance omp lanes get from intercom files.

**Context:**

Audit `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§1 intercom row, §3.12): no lolo equivalent of `.tmp/intercom/LANE-*` claims; closest hooks are `src/harness/reports.ts` (reports route exists) and agent-API scopes (`src/agent/api/router.ts:11-15`). Dedup: `TASK-claim-manifest-machine-checkable-lane-ownership-protocol` covers the local `scripts/claims.ts` protocol for omp-side lanes — different layer (host scripts, not the lolo agent surface); this ticket depends on that protocol's shape being decided first. Also flagged as missing coverage in `.tmp/intercom/PROGRESS.md` (harness-review-plan-2026-11-24 B lane).

**Acceptance Criteria:**

- [ ] Operator decision recorded: `agent:report` scope semantics (advisory vs gating, expiry, glob claim shape).
- [ ] Claim/read surface over `src/harness/reports.ts` + agent API, principal-scoped.
- [ ] Reuses the claim-manifest event shape; no second claim store.
- [ ] `bun run check` green incl. negative scope tests.


git issue: 383aaa2

## Related Files

- `src/harness/reports.ts`, `src/harness/reports-spool.ts`, `src/agent/api/router.ts:11-15`

**Related:** `TASK-claim-manifest-machine-checkable-lane-ownership-protocol.md`, `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§3.12)
