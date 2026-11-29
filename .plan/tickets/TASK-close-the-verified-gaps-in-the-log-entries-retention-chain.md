<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Close the verified gaps in the log_entries retention chain

**Status:** In Progress
**Priority:** medium
**Label:** observability
**Effort:** Medium

**Summary:**
Retention already exists on dev; this ticket closes verification gaps rather than adding a second policy. `src/logger/retention.ts:22,63-89` deletes `log_entries` older than the `log_retention_days` cutoff in 5,000-row chunks, and `src/cron/jobs.ts:66-73` runs it daily at 03:30. Git issue `be4d8b1`.

**Caveats:** TOCTOU ruled out (one cutoff per pass); data races serialized by chunk transactions; partial failure logged and retried by cron; observability via deleted-count log; no duplicate retention policy.

**Context:**
Verification complete: all retention links are present and no source gap was found. `plan:validate` format/linkage gates are OK; only the expected linked-worktree index sync and missing generated-artifact gates fail. Git issue `be4d8b1`.

**Acceptance Criteria:**

- [x] Verify the knob is seeded and admin-editable: `src/admin/config.ts:169`, `src/routes/admin/system-config.ts:137-165`
- [x] Verify the delete filter column is indexed: `src/db/migrations/001_core.ts:493` indexes `log_entries(created_at)`
- [x] Verify DBTransport writes rows: `packages/core/src/logger/transports/db.ts:46-64`, registered at `src/server/start.ts:396-397`
- [x] Verify a regression pass deletes only rows outside the window: `src/logger/retention.test.ts:14-38`
- [x] Confirm `plan:validate` adds no format or linkage findings from this ticket
