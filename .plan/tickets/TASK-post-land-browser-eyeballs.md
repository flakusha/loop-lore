<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: post-land browser eyeballs (9 owed checks)

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Caveats:** manual verification, flaky tests

**Summary:**

Grouped post-land browser verification owed after the web-features slices
landed: nine eyeball/smoke items that unit and e2e suites did not cover
live. Each item is a checklist AC; any failure found becomes its own
defect (file and link, do not fold silently into this ticket).

**Context:**

Evidence: I frontend residuals, grouped per interview default Q4a
(frontend grouping). Sources: .tmp/intercom/FOLLOWUPS-hier-1216.md §3
(post-land browser eyeballs row),
.tmp/intercom/FOLLOWUPS-intercom-1216.md (frontend residuals).

**Acceptance Criteria:**

- [ ] W01 live eyeball in a real browser (visual/behavioral pass)
- [ ] W09 live eyeball in a real browser (visual/behavioral pass)
- [ ] System-tab smoke pass
- [ ] TXT persona-host check

git issue: 3ccf217

- [ ] Textfield focus-to-Accept flow check
- [ ] Char-create partials includes render check
- [ ] Markuplint nit dispositioned (fixed or waived with reason)
- [ ] Chat-branches 429 flake dispositioned (reproduced/fixed or waived
  with evidence)
- [ ] Messages-API paging semantics verified against the client contract
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated