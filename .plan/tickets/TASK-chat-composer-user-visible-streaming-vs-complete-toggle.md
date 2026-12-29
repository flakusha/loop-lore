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

## Resolution (2026-12-30)

Verified shipped on dev; branch `next-cycle-1230`:

- Composer toggle UI: `src/components/chat/input-area.html:563-570`
  (`data-testid="stream-toggle"`, `toggleStreamResponses()`, `_streamResponses`,
  `t('chat.input.toggleStreaming')`).
- Composer factory: `src/frontend/alpine/composer-pre-send.ts:118,223-243`
  (`_streamResponses`, per-chat/global localStorage persistence, `toggleStreamResponses`).
- Dispatch honours preference: `src/frontend/alpine/chat-generation-polling.ts:139`;
  `src/frontend/alpine/chat-generations.test.ts:151-176` covers SSE vs polling.
- Per-chat persisted setting: `src/frontend/alpine/chat-settings.ts:151-152,277,427`;
  `src/components/chat/chat-settings-modal/_chat-behavior.html:20-27`; schema
  `src/validation/schemas/chat.ts:89`; route `src/routes/chats/manage.ts:168`; service
  `src/chat/service/crud/update.ts:238-240`.
- i18n: `chat.input.toggleStreaming` present in all 10 locales under `src/public/locales/`.
- Targeted run: 106 pass / 132 skip / 0 fail across 6 alpine/htmx test files.
