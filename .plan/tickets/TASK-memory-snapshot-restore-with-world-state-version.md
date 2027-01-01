<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Memory snapshot/restore with world-state version

**Status:** Done
**Status Note:** Verified 2027-01-01 — migration `041_branch_scoped_snapshots.ts:7-29` adds `game_states.branch_id`, `actor_memories.world_version` (default 0) and `actor_memories.branch_id`; inject filter rejects future-version and cross-branch memories (`src/memory/provision.ts:144-150`), caller supplies version/branch (`src/assistant/prompt/sections/memories-helpers.ts:114-117,286-287`, `memories.ts:94-95`); manifest `schema-manifest.ts:2182-2183`; tests `src/memory/provision.test.ts:55-64`. `docs/spec` carries no memory-snapshot doc section (no doc line added).
**Priority:** low
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems

**Summary:**

Bind a memory to a world_version snapshot so branched chat sessions (TASK-world-state-management) do not leak across realities. Add memory.world_version: int; injectMemories filters by world_version <= viewer.world_version; migration adds the column and back-fills with the current head version.

Source: docs/research/memory-isolation-and-world-timeline.md §3. Parent: IDEA-memory-knowledge-isolation-and-world-timeline.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated
- [x] Add a per-branch version key (branch-scoped snapshot key) alongside `world_version` so branched sessions restore the correct memory snapshot, reusing the `branch_id` on `game_states` scoped in `FEAT-message-swipe-replay-branch.md` — loop-lore-native from described behavior only; no vendored/copied upstream code/manifest/schema/spec; comparator ≤1 line, pattern reference only; no AGPL/GPL source.
