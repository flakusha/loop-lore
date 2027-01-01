<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: prompt version history (user overrides only: snapshot, diff, restore)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** partial failure, rollback, idempotency

**Summary:**

Snapshot user-saved prompt preset overrides into a prompt_versions table on save, with diff and restore UI. Built-in presets stay release-versioned and are out of scope. Decision settled: PLAN-index-1214g S4.

**Context:**

Evidence: src/assistant/prompt/presets.ts save path has no versioning; no prompt_versions in src (grep 2026-12-14). TASK-asset-versioning covers assets only and does not subsume this. Sources: .tmp/intercom/PLAN-index-1214g.md S2 #7, .tmp/research/similar-projects-and-gaps-2026-12-13.md XG-14, both 1216 scout inventories.

**Acceptance Criteria:**

- [ ] prompt_versions migration + snapshot on user-override save
- [ ] Diff + restore surface over snapshots; built-in presets untouched
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 19338db
