<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: remote-backup object deletion missing (B6 residual)

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Caveats:** data loss, stale state

**Summary:**

Deleting a remote backup removes the local record but not the remote object, leaving orphaned objects in remote storage indefinitely (the only open NEXT-STEPS residual, B6). Backup deletion must also delete the remote object, with failures surfaced rather than silently orphaning the object.

**Context:**

Evidence (.tmp/intercom/FOLLOWUPS-research-1216.md S2): remote-backup object deletion is the only open NEXT-STEPS residual B6; no ticket found at scout time. Sources: .tmp/research/gap-reconcile-1216.md B6, NEXT-STEPS tier1 1.7 note, .tmp/intercom/FOLLOWUPS-research-1216.md S2, .tmp/intercom/FOLLOWUPS-hier-1216.md S1.

**Acceptance Criteria:**

- [x] Deleting a remote backup deletes the remote object as well as the local record
- [x] Remote deletion failure is surfaced/logged (no silent orphan); local-record handling on failure is defined and tested
- [x] Regression tests cover successful remote deletion and the remote-failure path
- [x] Implementation complete
- [x] Tests passing
- [x] Documentation updated

git issue: 3e24a55

## Resolution (2026-12-17)

Implemented stored-backup deletion: `deleteBackupForOwner` (`src/resource/backup-records.ts`)
removes the `backup_records` row that holds the backup payload, exposed as
`DELETE /api/v1/settings/backups/:id` (owner-scoped: 401 / 403 / 404 / 500). A
failed delete throws and the route returns a fixed 500 message while logging
the detail, so no silent orphan is reported and the row is left intact.
This repo has no separate remote object store or endpoint - the payload lives
in the row - so row deletion is object deletion. Covered by direct tests
(owner, non-owner, unknown, trigger-abort) in
`src/resource/external-storage.test.ts` and route tests in
`src/generation/generation-routes/quota-state.test.ts`; `docs/reference/api.md`
regenerated.
