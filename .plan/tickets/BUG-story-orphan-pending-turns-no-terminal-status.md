<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: story orphan pending turns never reach a terminal status

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** partial failure, stale state, idempotency

**Summary:**

Story accept branches can leave turns stuck in pending forever: some accept paths never write a terminal status (escalated/failed/regenerating), so orphaned pending rows accumulate with no sweeper to reclaim them.

**Context:**

Evidence: CONFIRMED-LIVE in .tmp/research/gap-reconcile-r1-1210.md B2 (bughunt #3) and .tmp/research/next-issues-harvest-2026-12-10.md #14. Fix direction: write terminal status per accept branch via the turn status machine, plus a stale-pending sweep; test asserts final DB status per branch. Sources: .tmp/intercom/FOLLOWUPS-research-1216.md S4.

**Acceptance Criteria:**

- [ ] Every accept branch writes a terminal turn status
- [ ] Stale-pending sweep (or accept route) reclaims orphans; per-branch final-status tests
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: cd6428c
