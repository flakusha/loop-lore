<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: autonomy governor tryConsume read-then-upsert overruns cap (no CAS)

**Status:** Done
**Priority:** high
**Effort:** Small
**Caveats:** TOCTOU, data races, parallelism, idempotency

**Summary:**

tryConsume loads the window, computes nextCount = win.count + 1, then upserts unconditionally. Two concurrent consumes both read N, both pass, both write N+1; the budget cap is silently exceeded by concurrency degree under parallel dispatch (cron + manual overlap).

**Context:**

Evidence: src/autonomy/governor/index.ts cache/DB load, nextCount compute, unconditional onConflict.doUpdateSet upsert (no transaction, no count/window CAS); governor cache widens the race beyond DB concurrency. Fix direction: CAS update WHERE window_count = count AND window_start_at = start plus bounded retry, cache load inside the retry loop. Sources: .tmp/research/gap-discover-r2-1210.md #3, .tmp/intercom/FOLLOWUPS-research-1216.md S3.

**Acceptance Criteria:**

- [x] Promise.all of N consumes at cap 1 admits exactly 1 (regression test mirrors random-encounters shape)
- [x] Conditional CAS write with bounded retry; cache load inside retry loop
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated


git issue: 995cf93

## Resolution

Already fixed on dev.

- `src/autonomy/governor/index.ts:171-262` — bounded CAS loop (`MAX_CAS_ATTEMPTS = 16`): cache/DB load inside the loop (`:179`), cap check before write (`:183-208`), insert uses `onConflict.doNothing` (`:215-229`), update is conditional on `window_count = row.window_count AND window_start_at = row.window_start_at` (`:231-245`); zero affected rows → `cache.clear()` and retry (`:248-251`).
- Tests: `src/autonomy/governor/index.test.ts:104-109` (`Promise.all` concurrent consumes at cap 1 admit exactly one); 83 pass / 0 fail combined targeted run recorded in `.tmp/intercom/FIXED-1230-A-security.md`.
