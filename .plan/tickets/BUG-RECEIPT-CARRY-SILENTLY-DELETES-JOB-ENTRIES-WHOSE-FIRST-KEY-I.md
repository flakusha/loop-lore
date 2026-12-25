<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->
# BUG: receipt carry silently deletes job entries whose first key is quoted or dotted

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)
**Effort:** (none captured)

**Status:** Done
**Priority:** medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

Imported from git issue 1df5e25.

git issue: 1df5e25
**Resolution:** Not in this repo; OMP harness plugin already handles quoted and dotted segments and prunes only empty blocks. No landing SHA in audit.
