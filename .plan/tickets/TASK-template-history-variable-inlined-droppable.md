<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: template history with `{{variable}}` inlined — whole-section droppable

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Caveats:** accepted limitation, prompt assembly

**Summary:**

Accepted-limitation tracking item: when a `{{variable}}` is inlined into a
template, the template-history section built from that template cannot be
dropped as a whole section, because the history content is already
expanded into the surrounding prompt text. This ticket records the
limitation explicitly (rather than leaving it as folklore) and keeps the
door open to a whole-section droppable fix if one is later funded; until
then the behavior is documented as accepted, not silently broken.

**Context:**

Evidence: R §4 chat/story residual — `{{variable}}`-inlined template
history is not whole-section droppable.
Sources: .tmp/intercom/FOLLOWUPS-hier-1216.md §5 (template-history row),
.tmp/intercom/FOLLOWUPS-research-1216.md §4 (R §4).

**Acceptance Criteria:**

- [ ] Limitation reproduced and characterized (which variables/inlining

git issue: d8db5bf

  paths make the history section non-droppable)
- [ ] Accepted-limitation disposition recorded in user-facing/template
  docs: inlined-variable history is not whole-section droppable
- [ ] If a whole-section droppable fix is implemented instead, inlined
  history sections drop atomically and existing prompt tests pass
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated