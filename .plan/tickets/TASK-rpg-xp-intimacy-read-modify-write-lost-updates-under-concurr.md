<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: RPG XP/intimacy read-modify-write lost updates under concurrency

**Summary:** Root-cause slice: typed applyWorldInput(db, input) union with per-world epoch.
**Context:** XG-05 stale-premise rewrite, 2026-12-13 duplicate check; per-surface delta UPDATE already shipped.
**Acceptance Criteria:** Route chat/autonomy through applyWorldInput; add concurrent-mutation regression test.


**Status:** Not Started
**Status Note:** Not Started for the root-cause slice; checked AC items record the already-shipped per-surface delta UPDATE, not ticket completion (2026-12-13).
**Priority:** medium
**Effort:** Medium
**Epic:** epic-rpg-mechanics

## Summary

2026-12-13 correction (stale premise): the per-surface delta `UPDATE ... SET xp = xp + amount WHERE id` already shipped, which is why the first two AC items were checked — it prevents single-surface lost updates but does not fix the cross-surface root cause. This ticket is now the root-cause slice: introduce a typed `applyWorldInput(db, input)` union with a per-world epoch, route chat and autonomy write paths through it, and add a concurrent-mutation regression test (10+5+5 = 20, not 15). Keep the shipped per-surface delta UPDATE; do not regress it.

## Acceptance Criteria

- [x] Per-surface delta UPDATE shipped (original scope; verified, not ticket completion).
- [ ] `applyWorldInput(db, input)` typed union added with per-world epoch.
- [ ] Chat and autonomy write paths routed through `applyWorldInput`.
- [ ] Concurrent-mutation regression test (10+5+5 = 20, not 15).
- [ ] Documentation/plan cross-links updated.
