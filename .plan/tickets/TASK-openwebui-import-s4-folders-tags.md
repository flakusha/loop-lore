<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s4-folders-tags: OpenWebUI folders/tags/chat-tag links

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, tags, folders, p1
**Summary:** Import OpenWebUI tags and chat-tag associations, and preserve folder hierarchy as metadata/grouping with deterministic idempotent mapping.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S4). Depends on S0 (reader) and S2 (chat id mapping). Sample: 64 tags, 158 `resource_tag` rows (all chat), 7 folders with `parent_id` hierarchy, `chat.folder_id`.

**Scope:**

- Import `resource_type=chat` tag associations only.
- Map tag names 1:1 (normalize case/trim) and link to imported chats.
- Preserve folder path as provenance metadata when no native folder entity exists; if native folders exist, create by deterministic source id.
- Touchpoints: `src/routes/chats/*`, `src/chat/*` tag/folder surfaces; fallback metadata in chat import provenance.

**Non-goals:** No folder ACL import; no folder UI redesign; no cross-user folder ownership.

**Acceptance Criteria:**

- [ ] All 64 tag names / 158 chat-tag links from sample can be represented as imported labels/metadata without loss of association.
- [ ] Foldered chats retain folder name/path in metadata.
- [ ] Rerun is idempotent (no duplicate tags/links).
- [ ] Orphan folder/tag refs produce warnings, not import failure.
- [ ] `folder.data.system_prompt` and sensitive folder payloads are not auto-applied; treated as opt-in content (S5 boundary).

git issue: 056d732


**Sub-tasks (plan breakdown):**

- [ ] S4.1 `TASK-openwebui-tag-import` - tag + chat-tag link mapping.
- [ ] S4.2 `TASK-openwebui-folder-provenance` - folder hierarchy metadata/provenance.

**Risks / security notes:** Folder `data.system_prompt` may contain sensitive instructions; keep as inert provenance unless explicitly opted in.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S4)
- S0: `TASK-openwebui-import-s0-source-reader`
- S2: `TASK-openwebui-import-s2-db-chat-extractor`
