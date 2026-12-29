<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: IVSS fragment assembly version-allocation race

**Status:** Done
**Status Note:** [2026-12-29] closed against dev a03033615 — allocation is max+insert with unique-conflict detection and bounded retry (see Resolution).
**Priority:** medium
**Effort:** Small
**Caveats:** TOCTOU, data races, parallelism, idempotency

**Summary:**

Concurrent fragment-assembly calls can allocate the same version number for IVSS fragments (compute-max-then-insert without a unique guard or retry), so two assemblies collide on one version or one fails with a raw constraint error.

**Context:**

Evidence: src/generation/ivss/assembly.ts version allocation carries a ponytail note naming exactly this race (verified 2026-12-14). Sources: .tmp/intercom/PLAN-index-1214g.md S2 #11, .tmp/intercom/FOLLOWUPS-intercom-1216.md ivss section, .tmp/intercom/FOLLOWUPS-research-1216.md S8. Adjacent feature ticket TASK-ivss-continuation-and-assembly.md owns multi-input assembly; this ticket owns only the allocation atomicity.

**Acceptance Criteria:**

- [x] Version allocation atomic (unique constraint + bounded retry, or transactional max+insert)
- [x] Concurrent assembly test: distinct versions, no raw constraint failure surfaced
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated


git issue: 1898d81


## Resolution

Verified fixed on dev a03033615. `insertPendingAssembly`
(`src/generation/ivss/assembly.ts:153-188`) allocates the next version as
max(version)+1 inside a transaction and retries on a unique
`(scenario_id, version)` conflict instead of surfacing the raw constraint
error. Conflict classification is isolated in `isVersionConflict`
(`src/generation/ivss/assembly.ts:119-126`), which matches both the SQLite
`UNIQUE constraint failed: ...scenario_assemblies.version` text and the
`uq_scenario_assemblies_scenario_version` index name, so a conflict on the
version column is distinguishable from unrelated constraint failures.
Retries are bounded; exhaustion raises a clear error naming the scenario
(`assembly.ts:188`). The TOCTOU window the ticket describes is closed.
