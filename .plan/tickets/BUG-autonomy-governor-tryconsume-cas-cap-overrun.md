<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: autonomy governor tryConsume read-then-upsert overruns cap (no CAS)

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Caveats:** TOCTOU, data races, parallelism, idempotency

**Summary:**

tryConsume loads the window, computes nextCount = win.count + 1, then upserts unconditionally. Two concurrent consumes both read N, both pass, both write N+1; the budget cap is silently exceeded by concurrency degree under parallel dispatch (cron + manual overlap).

**Context:**

Evidence: src/autonomy/governor/index.ts cache/DB load, nextCount compute, unconditional onConflict.doUpdateSet upsert (no transaction, no count/window CAS); governor cache widens the race beyond DB concurrency. Fix direction: CAS update WHERE window_count = count AND window_start_at = start plus bounded retry, cache load inside the retry loop. Sources: .tmp/research/gap-discover-r2-1210.md #3, .tmp/intercom/FOLLOWUPS-research-1216.md S3.

**Acceptance Criteria:**

- [ ] Promise.all of N consumes at cap 1 admits exactly 1 (regression test mirrors random-encounters shape)
- [ ] Conditional CAS write with bounded retry; cache load inside retry loop
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 995cf93
