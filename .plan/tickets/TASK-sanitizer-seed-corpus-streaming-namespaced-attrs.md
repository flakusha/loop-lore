<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: sanitizer seed corpus plus streaming/namespaced-attr gaps (FU-8)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** security, verification owed

**Summary:**

Close the FU-8 sanitizer gaps: add a seed corpus that exercises the sanitizer against known-bad inputs, and fix the streaming and namespaced-attribute gaps the corpus exposes (attributes split across chunks, namespaced attributes bypassing checks).

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (sanitizer seed corpus + streaming/namespaced-attr gaps, FU-8) citing FOLLOWUPS-research-1216.md S1.

**Acceptance Criteria:**

- [ ] Seed corpus added: known-bad inputs (including streaming-split and namespaced-attribute cases) pinned as sanitizer fixtures
- [ ] Streaming gap fixed: sanitizer verdict identical whether input arrives whole or in chunks
- [ ] Namespaced-attribute gap fixed: namespaced attributes checked with the same rules as plain attributes
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 75f16a3
