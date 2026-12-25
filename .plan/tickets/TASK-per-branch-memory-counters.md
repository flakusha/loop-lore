<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: per-branch memory counters (E7)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** prerequisite dependency, branch state

**Summary:**

Memory counters are currently chat-scoped, so branched sessions share
counter state across branches. Add per-branch memory counters (E7) so
each branch tracks its own memory counts. Prerequisite:
BUG-sectionbuilder-interface-missing-included-memory-ids-field.md is
already ticketed — confirm its landing (or its included-memory-ids
contract) before/alongside this work, since the counters depend on the
section-builder knowing which memory ids were included per branch.

**Context:**

Evidence: E7 per-branch memory counters; cross-scout agreement (I+R).
Sources: .tmp/intercom/FOLLOWUPS-hier-1216.md §5 (per-branch memory
counters row), .tmp/intercom/FOLLOWUPS-intercom-1216.md,
.tmp/intercom/FOLLOWUPS-research-1216.md §9. Prerequisite ticket:
BUG-sectionbuilder-interface-missing-included-memory-ids-field.md.

**Acceptance Criteria:**


git issue: 494a598

- [ ] Prerequisite BUG-sectionbuilder ticket landed or its contract
  explicitly consumed (record which in this ticket)
- [ ] Memory counters are keyed per branch (branch-scoped reads/writes;
  switching branches shows that branch's counters, not the sibling's)
- [ ] Existing chat-scoped behavior migrates without losing counts for
  the legacy/default branch
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated