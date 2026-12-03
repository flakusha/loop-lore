<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness ticket-index sync enforcement decision

**Status:** Not Started

**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Decide: promote the `plan - ticket index (sync)` gate from ADVISORY to blocking, or keep it advisory as a documented best-effort cache. The three fixes that motivated this ticket are Done and `bun run plan:sync` reports 0 actionable; the remaining findings are advisory. Record the decision; implement the smaller half.

**Context:**

Verified 2026-12-03 (orphan-wire review): 4,779 index entries; the three upstream fixes are Done in the index — `BUG-giwt-sync-fix-needs-two-passes-to-converge-when-an-index-ent` (bd65207), `BUG-giwt-plan-gates-report-112-phantom-actionable-issues` (2dfa43a), `TASK-plan-index-orphan-phantom-cleanup` (d398180) — and `bun run plan:sync` reports 0 actionable. Remaining findings are advisory (placeholder hashes, orphan/foreign issues, epic-unbound); index writes in linked worktrees are deferred to post-merge regeneration. The gate still sits in ADVISORY_GATES (`scripts/check/parallel/gate-table.mjs:291`), so the open question is posture, not breakage: blocking forces same-commit write-through; advisory accepts a best-effort cache only if `plan:validate` says so.

**Acceptance Criteria:**

- [ ] Decision recorded: blocking-with-write-through vs advisory-cache, with the enforcement point named (pre-commit hook, finalize Step 2, or gate promotion).
- [ ] If blocking: gate promoted out of ADVISORY_GATES and a same-commit write-through path exists.
- [ ] If advisory: `plan:validate` states the cache posture and lists residual advisories (placeholder hashes, orphan/foreign issues, epic-unbound) as informational; the previously cited phantom-actionable and two-pass convergence bugs stay Done.
- [ ] `bun run plan:sync` / `plan:validate` green under the chosen posture (0 actionable; generated-artifact freshness handled separately).

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03-addendum-tracking.md`, `TASK-plan-index-orphan-phantom-cleanup` (Done d398180), `TASK-plan-validate-debt-cleanup` (open — separate debt), `BUG-giwt-sync-fix-needs-two-passes-to-converge-when-an-index-ent` (Done bd65207), `BUG-giwt-plan-gates-report-112-phantom-actionable-issues` (Done 2dfa43a), `epic-harness-integration.md`


git issue: 67e702f
