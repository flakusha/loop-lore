<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: size:check strict gate is red on dev (pre-existing over-budget files)

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-file-splitting
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

`bun run size:check` (the `size - strict` gate) is red on dev because a handful of pre-existing files sit above their declared `// size-allow:` budget. The gate blocks `bun run check` and every `giwt finalize`, so unrelated branches cannot land until the debt is cleared.

**Context:**

Observed on dev at the time of filing (`bun run size:check`, exit 1, "5 file(s) over 250 code lines - CI gate failed"):

- `src/integrations/harness/admin-settings.ts` — 254 code lines vs limit 250
- `src/integrations/harness/dispatch.ts` — 271 code lines vs limit 250
- `src/integrations/harness/generic-acp.ts` — 585 code lines vs limit 572
- `src/integrations/harness/model-discovery.ts` — 279 code lines vs limit 250
- `src/integrations/harness/profile-selector.ts` — 627 code lines vs limit 544

The integration branch `startup-federation-integration-1205` carries a second, older snapshot of the same class of debt (its own `size-allow` values lag the code): `generic-acp.ts` 572/570, `jsonrpc-process.ts` 313/310, `runtime.ts` 428/425, `packages/core/src/config/sections/harness.ts` 363/344. Those numbers are branch-local observations, not a target; recompute before acting.

No file in either list is touched by the startup/federation lanes — this is inherited debt that predates them.

Recomputed in this worktree before editing (7 files over budget): `src/server/start.ts` 375/360, `src/routes/admin/grading.ts` 389/350, `src/models/reaction-grade.ts` 299/250, plus four harness files (dispatch had grown to 319 code lines, profile-selector to 635). `generic-acp.ts` was already green at its 572 budget.

Constraints:

- The per-file budget comes from a `// size-allow: N` directive in the file first 512 characters; raising it is legitimate only for a cohesive single-purpose file and must carry a rationale.
- The default budget stays 250 code lines. Lowering the threshold or adding blanket waivers is not an acceptable fix.

**Acceptance Criteria:**

- [ ] `bun run size:check` exits 0 on dev (verified in the worktree; dev check belongs to the landing driver)
- [x] Every file listed above is either split into cohesive modules or carries a `// size-allow:` directive with a rationale comment
- [x] No behaviour change is introduced by the split (existing tests for the touched modules stay green)
- [x] The `size - strict` gate and the `size:check` script agree on the effective budget for every touched file

**Related:**

- `TASK-split-generic-acp-ts-protocol-adapter-size-debt.md` — owns the structural split of `generic-acp.ts`; that file share of this debt is tracked there, this ticket owns the gate being green overall. That file is green at its current 572 allowance in this worktree and was left untouched.
- `TASK-size-strict-debt.md`, `TASK-PLAN-SIZE-STRICT-DEBT.md` — earlier size-debt rounds (both Done).

git issue: 74b2609