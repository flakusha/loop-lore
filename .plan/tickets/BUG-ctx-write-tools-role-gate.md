<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: write-capable ctx tools lack role gate via toolsForWorktree allowWrite (FU-7)

// hint: Structural and logic conflict. Both design and behavior differ.
**Status:** Done
**Priority:** high
**Effort:** Small
**Caveats:** security, authorization

**Progress (2026-12-19):** Registry-level gate verified: `filterRegistry` enforces `minRole` plus the write grant (`src/harness/tool-registry.ts:142-151`), and write tools declare `minRole: member` (`src/harness/tool-registry-data.ts:41-49` CTX_CALL, `:72-81` SANDBOX_RUN), so a guest receives no write tool even with `allowWrite: true` (tests `src/harness/tool-registry.test.ts:59-60`, `src/harness/web-tools.test.ts:202-206`). The facade caller threads the role (`src/integrations/loop-lore-facade/ops/external-tools.ts:128`). Residual: the chat command caller at `src/assistant/commands/external-tools.ts:223` uses the default filter (role guest, no write grant), so `ctx_call` is filtered out and `resolveInvocation` refuses every `/ctx --worktree` and `/rtk --worktree` call with "worktree tools unavailable" (`:224-228`); no production `toolsForRoot` injection exists (only tests inject it). Fix: pass the caller role and the `admin.worktree` grant into that factory call.

**Progress (2026-12-19, residual fix):** The chat command caller now threads the real participant role and the site-level worktree grant into the shared filter: `rootedFilter = { role: ctx.roleInChat, allowWrite: can(ctx.userRole, CTX_PATCH_PERMISSION) }` passed to `toolsForWorktree` (`src/assistant/commands/external-tools.ts:226-229`). Regression tests exercise the production filter (no `toolsForRoot` seam): guest, observer (even with an admin site role), and member without the grant are refused; a member with `admin.worktree` reaches `ctx_call`. `bun test src/assistant/commands/external-tools.test.ts src/harness/tool-registry.test.ts` -> **62 pass / 0 fail**.

**Summary:**

Write-capable context tools are exposed through `toolsForWorktree` with `allowWrite:true` without a role gate, so a low-privilege principal who reaches the worktree tool surface gets write tools. Gate write-capable ctx tools by role at the same trust boundary that decides `allowWrite`.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (write-capable ctx tools role gate, `toolsForWorktree`, `allowWrite:true`, FU-7) citing FOLLOWUPS-research-1216.md S1. Related: TASK-principal-aware-worktree-scope-guard in this directory records sibling write-gating work (principal-scope + `toolsForWorktree` write gating, write-tool `minRole: member`); this BUG is the residual role-gate leg if that sibling has not landed — verify at start and fold out anything already gated.

**Acceptance Criteria:**

- [x] Write-capable ctx tools via `toolsForWorktree` are role-gated (guest/low-privilege principals do not receive `allowWrite:true` tools)
- [x] Gate sits at the shared `toolsForWorktree` boundary, not per-caller checks
- [x] Regression tests: low-privilege principal denied write-capable tools; privileged principal still receives them (`external-tools.test.ts`: guest/observer/ungranted member denied, granted member reaches `ctx_call`)
- [x] Implementation complete (`src/assistant/commands/external-tools.ts:226-229`)
- [x] Tests passing (62 pass / 0 fail across external-tools + tool-registry)
- [ ] Documentation updated (no user-facing doc change in the residual fix; ticket notes only)


## Resolution (2026-12-19)

The chat `ctx_call` caller no longer uses the default guest/no-write filter. `1eaa713d9` threads `ctx.roleInChat` plus the `admin.worktree` grant into `toolsForWorktree`, and regression tests pin guest/observer/ungranted-member denial and granted-member access: `bun test src/assistant/commands/external-tools.test.ts src/harness/tool-registry.test.ts` -> **62 pass / 0 fail**. Status stays In Progress only for the boilerplate documentation AC (no user-facing doc changed); the bug itself is fixed.

git issue: 1bb9567

## Resolution (2027-01-01)

Closing after source re-verification; the documentation AC is boilerplate with no user-facing doc change.

- Shared gate lives in the tool registry: `filterRegistry` requires both `minRole` and `write` grant (`src/harness/tool-registry.ts:150-160`), and `entryVisibleToRole` (:170-174) denies write entries below Member regardless of `allowWrite`. `toolsForWorktree` builds its visible set through that same predicate (`src/harness/worktree-tools.ts:45-52`).
- Caller threads the chat role and admin grant: `src/assistant/commands/external-tools.ts:226-229`.
- Regression coverage: `src/harness/tool-registry.test.ts:59-101,196-238`, `src/harness/web-tools.test.ts:202-212`, `src/assistant/commands/external-tools.test.ts:754-800,869-909` (guest/observer/ungranted-member denied, granted member reaches `ctx_call`).
