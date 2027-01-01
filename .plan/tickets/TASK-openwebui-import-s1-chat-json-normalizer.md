<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s1-chat-json-normalizer: OpenWebUI chat JSON export normalizer

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, chat, normalizer, p0
**Summary:** Extend chat import to accept OpenWebUI-exported chat JSON (single chat) by mapping it to `ImportedChat`/`ImportedMessage`, while keeping existing loop-lore/SillyTavern behavior unchanged.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S1). OpenWebUI exports chats as JSON with `history.messages` map + `history.currentId` or `messages[]` variants. Loop-lore already normalizes loop-lore JSON and SillyTavern JSONL via `src/chat/import/normalizer.ts` and imports through `src/routes/chats/import.ts` / `src/routes/chats/import-service.ts`.

**Scope:**

- Add OpenWebUI shape detection + parser in `src/chat/import/normalizer.ts` (and helpers as needed).
- Extend `src/chat/import/types.ts` format union/provenance only as needed (prefer minimal change).
- Reuse existing import route/service; no new API surface required.
- Tests: `src/chat/import/normalizer.test.ts`, `src/routes/chats/import*.test.ts`.

**Non-goals:** No DB direct read; no attachment binary import beyond metadata placeholders; no branch UI; no tool-call replay.

**Acceptance Criteria:**

- [ ] Importing a fixture OpenWebUI chat JSON creates one chat and N messages in active-leaf order.
- [ ] Detection distinguishes OpenWebUI shape (`history.messages` map + `history.currentId`, or OpenWebUI message keys like `parentId`/`modelId`) from loop-lore export (`chat.id/name` + `messages[].role/author/content`) and SillyTavern JSONL.
- [ ] Default linearization follows active leaf path (`currentId` -> walk `parentId`); for dual-format exports prefer explicit history graph.
- [ ] Timestamps (epoch sec/ms numeric) map to SQLite UTC via existing time helpers.
- [ ] Roles map `user` -> user, `assistant` -> assistant/character; empty-role rows skipped with warning.

git issue: ba723f5

- [ ] Original model id preserved as provenance metadata/warning, not as loop-lore model config.
- [ ] Unknown/unsupported blocks (`reasoning`, `function_call`) ignored with warnings; no crash.
- [ ] Messages over 5000 are rejected with existing cap behavior; existing loop-lore JSON and SillyTavern JSONL tests remain passing unchanged.

**Sub-tasks (plan breakdown):**

- [ ] S1.1 `TASK-openwebui-chat-json-detect-normalize` - format detection + active-leaf linearization.
- [ ] S1.2 `TASK-openwebui-chat-json-tests` - fixtures for history-map/currentId, messages-array variant, malformed/oversized.

**Risks / security notes:** Mis-detection against loop-lore format; oversized payloads. Mitigate with strict shape guards and existing 10MB/5000 caps.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S1)
- `src/chat/import/normalizer.ts`
- `src/chat/import/types.ts`
- `src/routes/chats/import.ts`
- `src/routes/chats/import-service.ts`
