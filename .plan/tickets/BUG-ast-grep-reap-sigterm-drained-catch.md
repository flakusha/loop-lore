<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: ast-grep reap is SIGTERM-only and abandoned drained catch (FU-4)

**Status:** Done
**Priority:** medium
**Effort:** Small
**Caveats:** process lifecycle, partial failure

// hint: Structural and logic conflict. Both design and behavior differ.
**Resolution (2026-12-19):** Both legs fixed in `src/harness/ast-grep-executor.ts:95-116`: the reap sends SIGTERM then escalates to SIGKILL after a 250 ms grace timer (`:95-103`), and `drained` is a `Promise.allSettled` over stdout/stderr/exited (`:106-110`) awaited through a bounded `Promise.race` with a 500 ms give-up timer (`:112-115`) - never an abandoned floating promise. Targeted run: `bun test src/harness/ast-grep-executor.test.ts src/frontend/pwa/sw-strategy.test.ts src/integrations/harness/repo-access/principal-scope.test.ts` -> 66 pass / 0 fail; the existing reap regression is `ast-grep-executor.test.ts:149`. Regression coverage added in `1eaa713d9` (`src/harness/ast-grep-executor.test.ts`): SIGKILL escalation for a SIGTERM-ignoring child, a rejected drain with no unhandled rejection, and bounded give-up when the killed child never exits or closes its pipes; `bun test src/harness/ast-grep-executor.test.ts` -> **11 pass / 0 fail**. Residual: the boilerplate documentation AC remains unchecked (no spec doc updated).

**Summary:**

The ast-grep child reap path sends SIGTERM only, so a child that ignores SIGTERM is never reaped, and the `drained` catch is abandoned (unawaited), so drain failures vanish silently. Escalate the reap (SIGTERM then SIGKILL after a grace period) and await/handle the drained promise.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (ast-grep reap SIGTERM-only + abandoned `drained` catch, FU-4) citing FOLLOWUPS-research-1216.md S1.

**Acceptance Criteria:**

- [x] Reap escalates beyond SIGTERM (grace period, then SIGKILL) so a SIGTERM-ignoring child is always reaped
- [x] `drained` promise awaited or its catch handled (no abandoned floating promise)
- [x] Regression test: child ignoring SIGTERM is reaped; drain rejection is surfaced/handled (`ast-grep-executor.test.ts`; 11 pass / 0 fail)
- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated


git issue: 21f69c6
