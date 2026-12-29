<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Message multi-select bulk actions

**Status:** Done
**Status Note:** 2026-12-26 re-verified (dev @af2cc666a): premature 2026-11-19 registry close superseded — selection primitive + message bulk shipped since (`src/frontend/alpine/chat-actions/message-bulk.ts` reducer/toolbar, `src/routes/messages/bulk.ts` delete/section/export with per-id `authorizeMessageDelete` guard and `collectChatExport`, tests `message-bulk.test.ts` + `bulk.test.ts` incl. cross-chat rejection and partial-failure `failed[]`). AC boxes ticked on that evidence.
**Scope:** Message multi-select bulk actions
**Priority:** medium
**Effort:** Medium

**Summary:**
Candidate-for-1.0.0 (feature-research #8, .tmp/intercom/FEATURE-RESEARCH-2026-11-11.md). Multi-select messages in the chat timeline with bulk delete / move-to-section / export-selection. Serves the operator-Required "message reaction, management, branching" leg.

**Context:**
The gallery already ships the exact pattern to copy: multi-select state, batch delete, zip download (`src/frontend/alpine/chat-types/gallery-batch-state.ts:4-8`, implemented in `chat-utils/gallery-batch.ts`; checkbox UX in `gallery-sidebar.html`). Messages have only per-message edit/delete/archive/forward/pin/reaction today. Reproduction: grep `bulkDelete|bulk-delete|multiSelect|multi-select|selectedMessageIds` over src/ matches gallery-batch only; giwt "message batch" search: no matches.

**Acceptance Criteria:**

- [x] Selection mode in the message list (checkbox or long-press/gesture, mobile-compatible with the 44px target rules)
- [x] Bulk delete with confirm + optimistic UI, reusing the existing per-message delete authorization per selected id (partial-failure surfaced, not silent)
- [x] Bulk move-to-section via the existing chat-sections assign endpoint semantics
- [x] Export selection to markdown/json via the existing chat-export formatter subset
- [x] Encrypted chats: bulk paths go through the same decrypt/gate helpers as single-message ops — no plaintext bypass
- [x] Unit tests: selection state reducer, bulk route authorization (cross-chat id rejected), partial-failure reporting

**Caveats:**

- Authorization must stay per-message (owner/participant checks) — a batch route MUST NOT widen access beyond what individual deletes allow.
- Read-only lane evidence; verify against dev HEAD at implementation time.

**Resolved:** 2026-11-19 registry-driven close: git issue b1251df (registry tip: 165dc2351 Konstantin Fedotov Close issue)

## Resolution (2026-12-30)

Verified shipped on dev; branch `next-cycle-1230`:

- Frontend selection/actions: `src/frontend/alpine/chat-actions/message-bulk.ts:69-190`
  (`messageBulk`, `reduceMessageSelection`, bulk delete/move/export; partial failure keeps failed
  ids selected).
- State + registration: `src/frontend/alpine/chat-types/message-bulk-state.ts:1-30`;
  `src/frontend/alpine/chat/bootstrap.ts:58,113`.
- Message-list templates: `src/components/chat/message-list.html:16,28` includes
  `_bulk-action-bar.html` and `_bulk-checkbox.html`.
- Backend routes: `src/routes/messages/bulk.ts:62+` (delete / section / export using per-id
  `authorizeMessageDelete` + `collectChatExport`).
- Tests: `src/frontend/alpine/chat-actions/message-bulk.test.ts`,
  `src/routes/messages/bulk.test.ts`; targeted run: 119 pass / 4 skip / 0 fail across 8 suites.
