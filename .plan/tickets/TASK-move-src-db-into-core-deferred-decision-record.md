<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Move src/db into core: deferred decision record

**Status:** Postponed
**Epic:** epic-monorepo-package-separation.md
**Priority:** low
**Effort:** Medium
**Caveats:** deferred operator decision — recommendation is keep deferred (golden-fixture migration cost, D1 rationale PSH:29); do not start without an operator call.

**Summary:**

**Context:**

Decision record for moving `src/db` into `packages/core`. Status: deferred (PSH:29,83,96). Cost driver is the golden-fixture migration; no current driving need. Revisit only if a package needs the db boundary without app-relative escapes.

**Acceptance Criteria:**

- [ ] Operator decision recorded here when revisited
- [ ] No implementation before that decision
