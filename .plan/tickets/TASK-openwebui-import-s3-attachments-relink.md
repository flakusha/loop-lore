<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s3-attachments-relink: OpenWebUI attachments/uploads relink

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, assets, attachments, p1
**Summary:** Import OpenWebUI `uploads/` image files and safe inline base64 message images as loop-lore assets, then relink imported chat messages to created assets.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S3). Depends on S0 (source reader) and S2 (chat extraction). Sample: 13 upload images in `uploads/<uuid>_<original>`; `file`/`chat_file` tables; `chat_message.files[]` may contain `data:image/...;base64,...` payloads.

**Scope:**

- Import OpenWebUI `uploads/` image files referenced by `file` rows as loop-lore assets owned by importing user.
- Decode safe inline base64 message images as asset candidates with size/MIME caps; relink messages to created assets.
- Relink `chat_file`/`message_id` associations to imported messages where possible.
- Touchpoints: `src/assets/*`, `src/routes/messages/post.ts` attachment patterns, `src/routes/chats/import-service.ts`, `src/chat/import/types.ts`; tests in import-service/asset suites.

**Non-goals:** No arbitrary executable uploads; no remote URL fetch from message HTML; no full OCR/AV pipeline in v1.

**Acceptance Criteria:**

- [ ] Importing sample uploads creates assets and links them to imported messages/chats when `chat_file.message_id` matches.
- [ ] Inline base64 image in a message becomes an asset + attachment, not an oversized inline blob in message content.
- [ ] Duplicate rerun does not duplicate assets (SHA-256/content hash + size idempotency key).
- [ ] Non-image/oversized/malformed base64 is skipped with warning, no crash.
- [ ] `file.path` is resolved relative to source root and confined by realpath under source root (path traversal blocked).

git issue: 8a71207

- [ ] Provenance recorded (`source=openwebui`, original file id/hash/path basename); never log base64 payload.

**Sub-tasks (plan breakdown):**

- [ ] S3.1 `TASK-openwebui-upload-asset-importer` - file table + uploads dir to assets.
- [ ] S3.2 `TASK-openwebui-inline-dataurl-asset-extract` - decode/relink inline base64 images.
- [ ] S3.3 `TASK-openwebui-chat-attachment-relink` - map chat_file/message_id to imported messages.

**Risks / security notes:** Path traversal from `file.path`; zip-slip-like names; decoder bombs; sensitive images. Mitigate with realpath under source root, MIME sniff, size caps, image-only allowlist.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S3)
- `src/routes/chats/import-service.ts`
- `src/routes/messages/post.ts`
- `src/assets/`
