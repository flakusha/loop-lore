<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: remote-backup object deletion missing (B6 residual)

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** data loss, stale state

**Summary:**

Deleting a remote backup removes the local record but not the remote object, leaving orphaned objects in remote storage indefinitely (the only open NEXT-STEPS residual, B6). Backup deletion must also delete the remote object, with failures surfaced rather than silently orphaning the object.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S2): remote-backup object deletion is the only open NEXT-STEPS residual B6; no ticket found at scout time. Sources: .tmp/research/gap-reconcile-1216.md B6, NEXT-STEPS tier1 1.7 note, .tmp/intercom/FOLLOWUPS-research-1216.md S2, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [ ] Deleting a remote backup deletes the remote object as well as the local record
- [ ] Remote deletion failure is surfaced/logged (no silent orphan); local-record handling on failure is defined and tested
- [ ] Regression tests cover successful remote deletion and the remote-failure path
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 3e24a55
