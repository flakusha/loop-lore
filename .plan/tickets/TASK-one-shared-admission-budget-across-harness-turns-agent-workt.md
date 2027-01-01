<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: One shared admission budget across harness turns, agent worktrees, and model backends

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-harness-integration

**Summary:** Consult one named, operator-visible shared admission budget from harness turns, agent worktrees, and local model backends so the three domains cannot sum above the intended ceiling.

**Context:** Three independent concurrency domains — harness turn queue (`src/integrations/harness/queue.ts:14-19,179`), agent-API worktree slots (`src/agent/api/queue.ts:16-17,144`), and the local-backend coordinator (`src/llm/multi-backend-composition.ts:85-121`) — could sum above the operator's ceiling, and remote harness flavors/models sit outside the coordinator. Implementation landed in the `promotion-1204` worktree: `shared-admission-budget.ts` with `LOOP_LORE_SHARED_ADMISSION_CEILING`, idempotent leases, and guards at all three admission points.

**Acceptance Criteria:**

- [ ] One named shared budget is consulted by all three paths.
- [ ] A single operator-visible ceiling controls them.
- [ ] Per-profile serialization and per-domain caps are unchanged when the ceiling is disabled.

**Caveats:** Lock lifecycle (agent worktree lease currently covers slot admission only; holding it across spawn needs `src/agent/api/worktree.ts`); parallelism (process-wide singleton — multi-instance safety unprobed); stale state (the quota ledger is not authoritative for this ceiling); idempotency (leases are idempotent).
