<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: typed world-input bus applyWorldInput (move/travel first union, per-world epoch)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, data races, authorization, idempotency, observability

**Summary:**

Introduce applyWorldInput(db, input) with a typed input union in src/worlds/, first union move/travel only (character + object location changes), epoch increment per applied input; route chat commands and src/autonomy/dispatch/ through it. setObjectState is a later slice on the same bus. Decision settled: PLAN-index-1214g S4.4.

**Context:**

Evidence: src/worlds/storage-mutations.ts has no applyWorldInput (grep none, 2026-12-14); root cause of ticketed `TASK-rpg-xp-intimacy-read-modify-write-lost-updates-under-concurr.md` (per-mutation guards instead of one bus). Sources: .tmp/intercom/PLAN-index-1214g.md S2 #3, .tmp/research/similar-projects-and-gaps-2026-12-13.md XG-05, .tmp/intercom/FOLLOWUPS-intercom-1216.md, .tmp/intercom/FOLLOWUPS-research-1216.md S8.

**Acceptance Criteria:**

- [ ] applyWorldInput ships with move/travel union + per-world epoch column
- [ ] Chat-command and autonomy-dispatch paths route through the bus; lost-update regression covered
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: e00c40a
