<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Chat App Import

**Overview:** Offline, read-only import of chats and companion data from third-party chat applications into loop-lore, starting with OpenWebUI (S0–S10) and generalizing to other chat app export formats (S11).

**Status:** Not Started
**Priority:** High
**Effort:** Large
**Type:** Feature Epic
**Tags:** import, openwebui, chat, sqlite, portability, security

## Summary

Source-reader, normalizers, and guardrails that bring chats, attachments, tags/folders, presets, memories, and documented deferrals from external chat apps into loop-lore's existing chat import service without touching source databases or restore paths. Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md`; research: `.tmp/research/openwebui-import-data-shape-2026-12-18.md`, `.tmp/research/openwebui-import-loop-lore-surface-2026-12-18.md`.

## Scope

- WAL-safe read-only OpenWebUI SQLite snapshot + schema/feature detection and redacted manifest (S0).
- Chat JSON normalization and DB chat/message extraction with active-leaf path selection (S1, S2).
- Attachments/uploads relink, folders/tags, presets/persona, and opt-in memories/notes (S3–S6).
- Inventory/deferral reports for knowledge/RAG re-embed and tools/functions with no code execution (S7, S8).
- Deny-by-default guardrails: no secrets, no vector DB import, no OpenWebUI DB restore target (S9, S10).
- Normalizer-plugin support for other chat app export formats (S11).

## Tickets

- `TASK-openwebui-import-s0-source-reader.md` — OpenWebUI source reader (WAL-safe, schema-detect)
- `TASK-openwebui-import-s1-chat-json-normalizer.md` — OpenWebUI chat JSON export normalizer
- `TASK-openwebui-import-s2-db-chat-extractor.md` — OpenWebUI DB chat/message extractor
- `TASK-openwebui-import-s3-attachments-relink.md` — OpenWebUI attachments/uploads relink
- `TASK-openwebui-import-s4-folders-tags.md` — OpenWebUI folders/tags/chat-tag links
- `TASK-openwebui-import-s5-presets-persona.md` — OpenWebUI model presets/prompts/persona mapping
- `TASK-openwebui-import-s6-memories-notes.md` — OpenWebUI memories/notes import (opt-in)
- `TASK-openwebui-import-s7-knowledge-rag.md` — OpenWebUI knowledge/RAG re-embed (deferred)
- `TASK-openwebui-import-s8-tools-inventory.md` — OpenWebUI tools/functions inventory (no auto-import)
- `TASK-openwebui-import-s9-guardrails.md` — OpenWebUI import guardrails (deny secrets/vectors/restore)
- `TASK-openwebui-import-s10-db-restore-guard.md` — OpenWebUI DB is not a restore target
- `TASK-openwebui-import-s11-other-chat-apps.md` — Other chat app import normalizers (P3)

## Related Epics

- `epic-import-export-io.md` — character/chat export and existing format normalizers
- `epic-openwebui-parity.md` — OpenWebUI UX parity (distinct from data import)
- `epic-database-backup-recovery.md` — restore path that OpenWebUI DBs must never enter
