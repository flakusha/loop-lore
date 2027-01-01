<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s2-db-chat-extractor: OpenWebUI DB chat/message extractor

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, sqlite, chat, p0
**Summary:** Extract chats/messages from an OpenWebUI SQLite snapshot into loop-lore chat-import bundles using the S0 reader, supporting normalized `chat_message` rows and legacy embedded chat history.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S2). Depends on S0 (WAL-safe snapshot + schema detect) and feeds S1 normalizer/import service. Observed sample: 64 chats / 877 `chat_message` rows; active leaf in `chat.current_message_id`; `chat.chat` blob has no embedded history/messages in this install.

**Scope:**

- Read `chat` and `chat_message` (preferred) from S0 snapshot; fall back to legacy `chat.chat.history.messages/currentId` blob when normalized rows absent.
- Build per-chat id->message map; select active path from `current_message_id` (fallback: latest assistant/user leaf by timestamp; then deterministic root-to-latest path with warning).
- Emit loop-lore import JSON bundles / normalized objects compatible with `src/chat/import/types.ts` and `importChat`.
- Optional script entrypoint `scripts/import-openwebui.ts` for operator-driven extraction/import.
- Integration tests with extracted fixtures exercising `normalizeChatImport`/`importChat`.

**Non-goals:** No direct write into loop-lore DB except through existing import service when executed; no multi-user ownership merge; no channel/message-table import.

**Acceptance Criteria:**

- [ ] Sample DB shape (normalized table, 64 chats/877 messages) can be enumerated and one selected chat converts to a valid `ImportedChat`.
- [ ] Active-leaf path matches `current_message_id` ancestry.
- [ ] Legacy embedded-history fixture imports with the same normalizer contract.
- [ ] Dual-format selection prefers `chat_message` rows when present; blob history used only when rows absent.

git issue: 32a1188

- [ ] Deterministic rerun produces same bundle IDs/order.
- [ ] Empty-role rows skipped; structured `output` ignored except optional warning count; `model_id` and source ids preserved in metadata/warnings for traceability.

**Sub-tasks (plan breakdown):**

- [ ] S2.1 `TASK-openwebui-db-chat-message-reader` - row/blob readers + dual-format switch.
- [ ] S2.2 `TASK-openwebui-active-leaf-linearizer` - tree walk + fallback rules.
- [ ] S2.3 `TASK-openwebui-chat-bundle-emitter` - emit loop-lore import JSON / call import service.

**Risks / security notes:** Wrong branch selection loses context; importing all branches may explode duplicates. Mitigate with default active-leaf + explicit `--include-branches` future flag.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S2)
- S0: `TASK-openwebui-import-s0-source-reader`
- S1: `TASK-openwebui-import-s1-chat-json-normalizer`
- `src/chat/import/types.ts`
- `src/chat/import/normalizer.ts`
- `src/routes/chats/import-service.ts`
