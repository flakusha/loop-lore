<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Unknown project gossip drop counter

**Status:** Not Started
**Priority:** Medium
**Effort:** Small
**Epic:** epic-scoped-projects-project-worktree-ecosystem
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Surface the `droppedUnknownProject` gossip drop counter in admin poll summaries, canonical commits `6aa4edcd6`+`852493bd3` on the unlanded `gapclosing-1224` stack.

**Context:**

Filed by the 2026-12-24 plan reconciliation (Cluster P, A4). The counter + poll-summary surfacing exist only on `gapclosing-1224`; implementation/actualization waits for that stack to land first (landing tracker A13 flips this ticket with SHAs). Git issue `159580e`.

**Acceptance Criteria:**

- [ ] `droppedUnknownProject` counter landed on dev (canonical `6aa4edcd6`+`852493bd3` or verified equivalent)
- [ ] Counter visible in admin poll-summary surfacing; unknown-project gossip drops increment it (not silently swallowed)
- [ ] Tests cover increment-on-drop and poll-summary output shape
