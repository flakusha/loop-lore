<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: I/O-heavy DB test files exceed Bun's 5s default per-test timeout under finalize load

**Status:** Done
**Priority:** high
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Under a loaded finalize host, 16 tests across 6 test files exceeded Bun's default 5000 ms per-test timeout (measured 5384 ms - 10404 ms), while the same tests complete in 55-267 ms on an idle host. Every failure was a timeout report, never a wrong assertion, so no logic defect exists. Four of the six files are hook-dominated: their setup builds a fresh file-backed SQLite DB per test (migrations + fsync) and Bun reports the overrun against the hook, not the body. A per-test third-argument timeout does not cover hook budgets; only a file-level setDefaultTimeout does.

Fixed by a file-level setDefaultTimeout(30_000,) in each of the 6 files, which overrides the runner-level --timeout=15000 for those files only: src/db/backup-restore.test.ts, src/routes/admin/db-backup.test.ts, src/integrations/harness/queue-store.test.ts, src/characters/services/emotion-avatar-service/restart-reconcile.test.ts, src/scripts/backfill-users-encryption-secret.test.ts, src/search/token-backfill.test.ts.

Evidence: research note .tmp/research/test-timeout-budgets-2026-12-03.md (16-failure inventory, per-file phase attribution, probe matrix, idle-vs-load measurements, repo timeout convention) and .tmp/intercom/FIXED-fix-test-file-timeouts-2026-12-03.md. Implementation commit d9590a8df248722714d38b036eb42b6ff7fac520 on branch fix-test-file-timeouts-2026-12-03.

**Related:** .plan/tickets/TASK-finalize-phase-2-unit-suite-flakes-on-hard-5000ms-budgets-un.md, .plan/tickets/BUG-admin-model-news-weight-change-test-times-out-under-parallel.md

Two earlier tickets cover the same defect CLASS (Bun's 5000 ms default timeout under parallel/finalize load): the first is the general class (2026-11-01, still Not Started, proposes raising the budget or serialising the suite), the second is a sibling instance in src/routes/admin/news.test.ts. This ticket is the concrete 6-file instance that now has a measured fix; the class ticket should be closed out or narrowed once this lands.

**Context:**

Not a logic defect: every failure is a timeout report on a test that is fast on an idle
host, so the constraint is a wall-clock budget, not behaviour. A per-test third-argument
timeout cannot cover hook time (fresh file-backed SQLite DB per test: migrations + fsync),
and Bun reports the overrun against the hook. Only a file-level setDefaultTimeout applies
to hook budgets.

**Acceptance Criteria:**

- [x] File-level setDefaultTimeout(30_000,) present in all 6 affected test files
- [x] No per-test timeout used as a substitute for the hook budget
- [x] Runner-level --timeout=15000 behaviour unchanged for every other test file
- [ ] Fix landed on dev and one full finalize run completes with these 6 files green
**Resolution:** Already fixed on dev by landing 1c86ce265.
