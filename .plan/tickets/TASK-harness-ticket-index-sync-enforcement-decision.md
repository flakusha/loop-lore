<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness ticket-index sync enforcement decision

**Status:** Not Started

**Git Issue:** none — decision pending, see TASK-harness-git-issue-registry-push-or-drop
**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Decide: promote the `plan - ticket index (sync)` gate from ADVISORY to blocking, or accept the ~35% md↔`index.json` drift as designed and stop paying the reconciliation tax. Record the decision; implement the smaller half.

**Context:**

Verified 2026-12-03 (addendum-tracking): 4,763 index entries in a 2.27 MB tracked `index.json`, yet ~35% of tickets disagree between `.md` and `index.json` (three disagreeing representations: md, index, git issue). The sync gate sits in ADVISORY_GATES (`scripts/check/parallel/gate-table.mjs:291`), so drift never fails a run and `sync --fix` stays optional. Either posture is defensible — blocking forces write-through discipline (index updated in the same commit as the md), advisory accepts the index as a best-effort cache — but the current mix (tracked authoritative-looking file + nobody enforcing it) produces phantom-actionable findings and two-pass `sync --fix` convergence bugs (see BUG-giwt-sync-fix-needs-two-passes-to-converge).

**Acceptance Criteria:**

- [ ] Decision recorded: blocking-with-write-through vs advisory-cache, with the enforcement point named (pre-commit hook, finalize Step 2, or gate promotion).
- [ ] If blocking: gate promoted out of ADVISORY_GATES and a same-commit write-through path exists (or `sync --fix` converges in one pass — fix the two-pass bug first).
- [ ] If advisory: `plan:validate` output states the cache posture so findings read as informational, and the phantom-actionable class (BUG-giwt-plan-gates-report-112-phantom-actionable-issues) is closed as by-design or fixed.
- [ ] `bun run plan:sync` / `plan:validate` green under the chosen posture.

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03-addendum-tracking.md`, `TASK-plan-index-orphan-phantom-cleanup`, `TASK-plan-validate-debt-cleanup`, `BUG-giwt-sync-fix-needs-two-passes-to-converge-when-an-index-ent`, `epic-harness-integration.md`
