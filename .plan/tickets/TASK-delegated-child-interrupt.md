<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: delegated-child interrupt leg (interruptDelegatedChild)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** parallelism, stale state

**Summary:**

Queue interrupt already shipped and must not be refiled; the missing leg is interrupting a delegated child run (`interruptDelegatedChild`). This ticket covers only that delegated-child leg: an operator action that interrupts a child run spawned by delegation, distinct from queue interrupt of a top-level turn.

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (delegated-child interrupt leg; queue interrupt DONE) citing FOLLOWUPS-research-1216.md S1 (harness-next #1, gap-discover #6 delegation half). Queue priority/interrupt/status filters verified in source on dev 2026-12-16 per FOLLOWUPS-hier-1216.md S0/S2 DONE rows.

**Acceptance Criteria:**

- [ ] `interruptDelegatedChild` path exists: delegated child run can be interrupted via the operator surface
- [ ] Interrupt of a delegated child does not disturb the parent run or sibling delegated runs (scoped test)
- [ ] Queue interrupt leg unchanged (no regression; not reimplemented here)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: a0cbf27
