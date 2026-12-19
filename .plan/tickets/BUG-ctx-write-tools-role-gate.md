<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: write-capable ctx tools lack role gate via toolsForWorktree allowWrite (FU-7)

**Status:** In Progress
**Priority:** high
**Effort:** Small
**Caveats:** security, authorization

**Progress (2026-12-19):** Registry-level gate verified: `filterRegistry` enforces `minRole` plus the write grant (`src/harness/tool-registry.ts:142-151`), and write tools declare `minRole: member` (`src/harness/tool-registry-data.ts:41-49` CTX_CALL, `:72-81` SANDBOX_RUN), so a guest receives no write tool even with `allowWrite: true` (tests `src/harness/tool-registry.test.ts:59-60`, `src/harness/web-tools.test.ts:202-206`). The facade caller threads the role (`src/integrations/loop-lore-facade/ops/external-tools.ts:128`). Residual: the chat command caller at `src/assistant/commands/external-tools.ts:223` uses the default filter (role guest, no write grant), so `ctx_call` is filtered out and `resolveInvocation` refuses every `/ctx --worktree` and `/rtk --worktree` call with "worktree tools unavailable" (`:224-228`); no production `toolsForRoot` injection exists (only tests inject it). Fix: pass the caller role and the `admin.worktree` grant into that factory call.

**Summary:**

Write-capable context tools are exposed through `toolsForWorktree` with `allowWrite:true` without a role gate, so a low-privilege principal who reaches the worktree tool surface gets write tools. Gate write-capable ctx tools by role at the same trust boundary that decides `allowWrite`.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (write-capable ctx tools role gate, `toolsForWorktree`, `allowWrite:true`, FU-7) citing FOLLOWUPS-research-1216.md S1. Related: TASK-principal-aware-worktree-scope-guard in this directory records sibling write-gating work (principal-scope + `toolsForWorktree` write gating, write-tool `minRole: member`); this BUG is the residual role-gate leg if that sibling has not landed — verify at start and fold out anything already gated.

**Acceptance Criteria:**

- [x] Write-capable ctx tools via `toolsForWorktree` are role-gated (guest/low-privilege principals do not receive `allowWrite:true` tools)
- [x] Gate sits at the shared `toolsForWorktree` boundary, not per-caller checks
- [ ] Regression tests: low-privilege principal denied write-capable tools; privileged principal still receives them
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 1bb9567
