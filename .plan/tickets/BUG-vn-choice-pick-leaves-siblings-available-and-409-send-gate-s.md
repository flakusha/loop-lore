<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: VN choice pick leaves siblings available and 409 send gate stays closed

**Status:** In Progress
**Priority:** high
**Effort:** Medium

**Summary:** VN choice pick leaves siblings available; 409 send gate stays closed.
**Context:** Filed by Lane A per research dossiers; Lane B implements in shared tree rpg-blocks-play-1220.
**Acceptance Criteria:** picking a choice invalidates siblings; send gate opens after pick; tests by Lane B.
**Caveats:** TOCTOU: pick vs send race; security: chat-scoped; authorization: participants; parallelism: shared tree; partial failure: pick persisted before gate release; rollback: revert; stale state: sibling invalidation required; data races: double-pick; idempotency: re-pick same choice no-op; observability: choice state in payload.
