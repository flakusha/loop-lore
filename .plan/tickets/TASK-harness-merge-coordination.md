<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness merge coordination (concerns protocol)

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-harness-integration
**Summary:** Formalize the `.tmp/concerns-*/CONCERNS.md` merge-ordering protocol: header/footer contract + finalize MUST-read rule + ledger line.
**Context:** Precedents: `.tmp/concerns-finalization/CONCERNS.md` (migration prefix collisions, generated-file collisions, source overlap) and `.tmp/concerns-branch-review/CONCERNS.md` (reparenting, MAX_MERGE_NODES truncation, fork-desync). Headers record scope/branches/dev-HEAD; footers record resolved concerns + fix commit.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Acceptance Criteria

- [ ] Documented header contract (scope, branches, dev HEAD, timestamp) + footer contract (resolved list, fix commit) in `docs/meta/workflow.md`.
- [ ] Finalize reads its branch's CONCERNS file first and appends ledger `msg: "finalize <branch> :: read concerns-<ws>"`.
- [ ] Migration-prefix renumber protocol becomes a mechanical gate (extends `scripts/check-migration-ordering.ts`), not prose.
- [ ] `.tmp/concerns-*/` dirs deleted before merge per `.tmp/` discipline.

**Status note (2026-12-31 reconcile):** stays Not Started — read-only finalize/worktree collision preflight landed as `0ab6cd95a` + `7e8f76c31`, but the `CONCERNS.md` header/footer contract, finalize MUST-read ledger line and mechanical migration-prefix gate ACs above remain unbuilt. Force-finalize skipped Step 2/3 gates; full `bun run check` not re-run on dev.\n\n## Related Files

- `docs/meta/workflow.md`, `scripts/check-migration-ordering.ts`, `scripts/worktree/commands/finalize.ts`

*Sync pending: no git issue yet — register via `giwt ticket` / `bun run plan:sync`.*


git issue: 0a63dda
