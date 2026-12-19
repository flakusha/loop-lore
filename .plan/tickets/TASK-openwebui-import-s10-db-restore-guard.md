<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s10-db-restore-guard: OpenWebUI DB is not a restore target

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, db, guardrails, p0
**Summary:** Make "OpenWebUI DB is source, not restore target" explicit in CLI/importer errors and docs; detect OpenWebUI schema signatures and refuse restore-style misuse.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S10). `restoreDbBackup()` (`src/db/backup-restore.ts`) validates SQLite header but expects loop-lore snapshot semantics and atomically replaces loop-lore live DB; restart-required and destructive. OpenWebUI schema is alembic-managed and incompatible.

**Scope:**

- Importer CLI/entrypoint refuses OpenWebUI DB passed as loop-lore restore snapshot with actionable "use OpenWebUI extractor" message.
- Schema signature detection (`alembic_version`, OpenWebUI tables like `chat_message`) for refusal.
- Docs/runbook note: do not use `POST /api/admin/db/restore` or `restoreDbBackup()` with OpenWebUI files; do not copy `webui.db` into loop-lore data dir.

**Non-goals:** No schema migration from OpenWebUI into loop-lore DB in place.

**Acceptance Criteria:**

- [ ] CLI/importer rejects OpenWebUI DB as loop-lore restore snapshot with clear message.
- [ ] No docs recommend copying `webui.db` into loop-lore data dir.
- [ ] Detection covers at least `alembic_version` + OpenWebUI table signatures (`chat_message`, `chat`, `auth`).

**Sub-tasks (plan breakdown):**


git issue: 13329f5

- [ ] S10.1 `TASK-openwebui-restore-target-detection` - schema signature refusal + docs note.

**Risks / security notes:** Accidental destructive replacement of loop-lore DB.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S10)
- `src/db/backup-restore.ts`
- `src/routes/admin/db-backup.ts`
