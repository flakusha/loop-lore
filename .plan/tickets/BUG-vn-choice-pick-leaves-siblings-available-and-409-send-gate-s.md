<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: VN choice pick leaves siblings available and 409 send gate stays closed

**Status:** Done
**Priority:** high
**Effort:** Medium

**Summary:** VN choice pick leaves siblings available; 409 send gate stays closed.
**Context:** Filed by Lane A per research dossiers; Lane B implements in shared tree rpg-blocks-play-1220.
**Acceptance Criteria:** [x] picking a choice invalidates siblings (selectVnChoice dismisses all other available choices in-chat inside the selection transaction; custom picks flow through the same path); [x] send gate opens after pick (no available rows remain; 409 still fires for genuinely pending unanswered sets); [x] tests by Lane B (vn-choices.test.ts FIX5 block: generated pick, custom pick, dismiss path unchanged).
**Resolution (Lane B, 2026-12-20):** AC met. Evidence: .tmp/intercom/FIXED-blocksplay-B-2026-12-20.md.
**Re-verified (2027-01-01):** `selectVnChoice` dismisses every other `available` sibling in the same transaction (`src/chat/service/vn-choices.ts:281-290`, predicate at `:232-241`), so the send gate reopens atomically. Status closed to Done.
**Caveats:** TOCTOU: pick vs send race; security: chat-scoped; authorization: participants; parallelism: shared tree; partial failure: pick persisted before gate release; rollback: revert; stale state: sibling invalidation required; data races: double-pick; idempotency: re-pick same choice no-op; observability: choice state in payload.

## Resolution (2027-01-01)

Re-verified against current source; all AC satisfied.

- `selectVnChoice` performs a single-shot CAS on `status = available` (`src/chat/service/vn-choices.ts:232-241`) and, inside the same transaction, dismisses every other available choice in the chat (`:281-290`), returning `dismissedSiblings` (`:310`). Custom picks flow through the same path.
- Because no available rows remain after a pick, the send gate opens; genuinely pending unanswered sets still return 409.
- Tests: `src/chat/service/vn-choices.test.ts:327-400` — generated pick dismisses 2 siblings (`:368-383`), pending query is empty (`:376-382`), custom pick dismisses 3 (`:385-395`), dismiss path leaves siblings available (`:397`).
