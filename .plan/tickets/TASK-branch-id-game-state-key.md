<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: per-branch `game_states.branch_id` state key

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** prerequisite dependency, branch state, migration

**Summary:**

Per-branch `game_states.branch_id` state key: game state rows should be
keyed/scopeable by branch so branched sessions do not share game state.
Whether this work belongs here or inside FEAT-message-swipe-replay-branch
is AC1 — that ticket's scope is swipe/replay branches (source-kind
provenance + generate-from remain open there), and TASK-memory-snapshot-
restore-with-world-state-version already cross-references a `branch_id`
on `game_states` as scoped in FEAT-message-swipe-replay-branch. If AC1
finds FEAT-message-swipe-replay-branch absorbs this key, amend THAT
ticket instead of building here, and record the outcome in this ticket;
if not absorbed, proceed with this ticket as filed.

**Context:**

Evidence: R §9 (plugin #12) — per-branch `game_states.branch_id` state key
if the FEAT-message-swipe-replay-branch amend does not absorb it.
Sources: .tmp/intercom/FOLLOWUPS-hier-1216.md §5 (branch-id row),
.tmp/intercom/FOLLOWUPS-research-1216.md §9. Cross-references:
FEAT-message-swipe-replay-branch.md (swipe/replay branch scope),

git issue: 030c123

TASK-memory-snapshot-restore-with-world-state-version.md (already cites
`branch_id` on `game_states` scoped in the FEAT ticket).

**Acceptance Criteria:**

- [ ] AC1 absorbability check FIRST: verify whether
  FEAT-message-swipe-replay-branch (as amended) absorbs the per-branch
  `game_states.branch_id` key; record the outcome in this ticket. If
  absorbed, amend that ticket instead and close this one as absorbed —
  do not implement here. Proceed below only if not absorbed.
- [ ] `game_states` rows are keyed/scoped by `branch_id` (migration +
  read/write paths scope by branch; legacy rows backfill to the default
  branch)
- [ ] Branched sessions restore/write their own branch's game state
  (sibling branch state untouched)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated