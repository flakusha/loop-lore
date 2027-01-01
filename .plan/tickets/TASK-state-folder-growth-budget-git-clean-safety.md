<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: State-folder growth budget + git-clean safety

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-state-folder-db-maintenance
**Tags:** state-dir, gitignore, observability, maintenance

**Summary:** Give the state folder a growth budget (size/file-count ceiling plus alert) and keep scratch, spill, and snapshot artifacts out of version control.

**Context:** Unbounded state-folder growth (orphan spills, snapshots, WAL sidecars) already caused one observed incident (279 never-pruned files behind the spill sweeper). A budget turns silent growth into a visible signal, and git-clean safety ensures maintenance artifacts never become tracked files: state artifacts stay gitignored, and no sweep or backup may write inside tracked dirs. Precedent: the six generated `.plan` artifacts are untracked plus gitignored and regenerated on demand rather than committed.

**Acceptance Criteria:**

- [ ] Growth budget defined (size and file-count ceilings for the state folder) with a check/alert when exceeded.
- [ ] State artifacts (spill, snapshots, WAL/SHM sidecars, scratch) are gitignored; no ticket in this epic introduces a tracked scratch file.
- [ ] A gate or scheduled check verifies the working tree picks up no state artifacts (advisory at minimum).
- [ ] Documentation updated (state/instance guide: where state lives, what the budget is).

**Caveats:** Budget ceilings are advisory alerts first, hard failures only with operator approval — a full disk from a hard-failing budget check is worse than growth. Gitignore rules do not apply to already-tracked files; if a state artifact is tracked, it must be `git rm --cached` first.


git issue: a070e9f
