<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: VN choice pick leaves siblings available and 409 send gate stays closed

**Status:** In Progress
**Priority:** high
**Effort:** Medium

**Summary:** VN choice pick leaves siblings available; 409 send gate stays closed.
**Context:** Filed by Lane A per research dossiers; Lane B implements in shared tree rpg-blocks-play-1220.
**Acceptance Criteria:** [x] picking a choice invalidates siblings (selectVnChoice dismisses all other available choices in-chat inside the selection transaction; custom picks flow through the same path); [x] send gate opens after pick (no available rows remain; 409 still fires for genuinely pending unanswered sets); [x] tests by Lane B (vn-choices.test.ts FIX5 block: generated pick, custom pick, dismiss path unchanged).
**Resolution (Lane B, 2026-12-20):** AC met. Evidence: .tmp/intercom/FIXED-blocksplay-B-2026-12-20.md.
**Caveats:** TOCTOU: pick vs send race; security: chat-scoped; authorization: participants; parallelism: shared tree; partial failure: pick persisted before gate release; rollback: revert; stale state: sibling invalidation required; data races: double-pick; idempotency: re-pick same choice no-op; observability: choice state in payload.
