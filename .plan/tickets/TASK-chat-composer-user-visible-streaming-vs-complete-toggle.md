<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Chat composer: user-visible streaming vs complete toggle

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Done
**Status Note (2026-12-19, W6 — WC-streaming-writer):** writer/toggle verified present on the branch; round-trip tests added in W5.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-chat-product-features

## Summary

Backend exposes both paths (src/generation provider complete + stream; tests exercise streaming:false vs true) but composer has no UX choice; epic-generation-flow-control covers pause/throttle/concurrency, not stream mode. Sources: chat-generations.ts connectGenerationSSE/cancelGeneration, chat-variants.ts continueMessage/retryFromPoint. Acceptance: per-chat (persisted) + per-message toggle; non-streaming path renders on done; stop button aborts either path.

## Acceptance Criteria

- [x] Implementation complete — writer/toggle verified present: `streaming` in chat schema (`src/validation/schemas/chat.ts:89`), route (`src/routes/chats/manage.ts:145`), service update (`src/chat/service/crud/update.ts:218-221`), and the "Stream responses" toggle (`src/components/chat/chat-settings-modal/_chat-behavior.html:18`)
- [x] Tests passing — round-trip false/true/null + omitted-field tests added in `src/chat/service/crud/update.test.ts` (W5)
- [x] Documentation updated — self-describing chat setting; no separate doc surface changed, ruling 12a kept the column with no migration

## Amendment (2026-12-19, W6 — WC-streaming-writer)

Ruling 12a: add the writer / chat-setting toggle for `chats.streaming` (keep the column, no migration). W5 verified the writer and toggle were already present on the branch and added the missing proving tests; evidence in `FIXED-chat-core-fixes-1218-laneW5.md`.
