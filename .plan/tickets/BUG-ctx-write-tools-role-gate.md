<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: write-capable ctx tools lack role gate via toolsForWorktree allowWrite (FU-7)

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Caveats:** security, authorization

**Summary:**

Write-capable context tools are exposed through `toolsForWorktree` with `allowWrite:true` without a role gate, so a low-privilege principal who reaches the worktree tool surface gets write tools. Gate write-capable ctx tools by role at the same trust boundary that decides `allowWrite`.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (write-capable ctx tools role gate, `toolsForWorktree`, `allowWrite:true`, FU-7) citing FOLLOWUPS-research-1216.md S1. Related: TASK-principal-aware-worktree-scope-guard in this directory records sibling write-gating work (principal-scope + `toolsForWorktree` write gating, write-tool `minRole: member`); this BUG is the residual role-gate leg if that sibling has not landed — verify at start and fold out anything already gated.

**Acceptance Criteria:**

- [ ] Write-capable ctx tools via `toolsForWorktree` are role-gated (guest/low-privilege principals do not receive `allowWrite:true` tools)
- [ ] Gate sits at the shared `toolsForWorktree` boundary, not per-caller checks
- [ ] Regression tests: low-privilege principal denied write-capable tools; privileged principal still receives them
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 1bb9567
