<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s0-source-reader: OpenWebUI source reader (WAL-safe, schema-detect)

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, sqlite, p0
**Summary:** Add a read-only OpenWebUI source reader that takes a WAL-safe SQLite snapshot, detects schema/feature shape, and emits a redacted manifest for downstream importers. No writes to the OpenWebUI source; no loop-lore DB restore.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S0). Research: `.tmp/research/openwebui-import-data-shape-2026-12-18.md`, `.tmp/research/openwebui-import-loop-lore-surface-2026-12-18.md`. Observed local install: `webui.db` 20.6MB + `webui.db-wal` 4.3MB + `webui.db-shm`; `alembic_version=3b7e1c9a5f20` plus legacy `migratehistory` (18 rows, 2025-06-29); normalized `chat_message` rows present (64 chats / 877 messages) while `chat.chat.history/messages` absent in sample.

**Scope:**

- Offline/local read-only adapter that snapshots OpenWebUI SQLite safely, detects schema/features, and exposes normalized source records/manifests for later importers.
- CLI/script entrypoint (node/bun script) that reads `../open-webui-data/` or a supplied path; no server route required in v1.
- New `src/integrations/openwebui-import/` (or `scripts/openwebui-import/`) module; tests under `src/integrations/openwebui-import/*.test.ts`.
- Must not touch `src/db/backup-restore.ts` restore path.

**Non-goals:** No writes to OpenWebUI dir; no loop-lore DB restore; no web UI; no secret import.

**Acceptance Criteria:**

- [ ] Given a dir containing `webui.db` + `webui.db-wal`, reader uses a WAL-safe snapshot and reads expected row counts without modifying source files.
- [ ] Given missing/partial DB files, fails with actionable error (no partial silent import).
- [ ] Schema detection correctly classifies the observed install as `normalized_chat_message=true`, `chat_blob_history=false`.
- [ ] Manifest includes `{sourceRoot, dbSnapshotPath, alembicVersion, tablesPresent, counts, warnings}` and redacts secrets/absolute user-home path segments where configured.
- [ ] Snapshot is created via SQLite backup API / `VACUUM INTO` equivalent on a read-only-opened source; if WAL exists, require snapshot or both WAL+SHM copy.

git issue: 8ac6ca4

- [ ] Secret columns/keys denied at read boundary (no `auth.password`, `api_key`, `oauth_session`, `auth_session`, MFA/session secrets, secret-bearing `config` keys).

**Sub-tasks (plan breakdown):**

- [ ] S0.1 `TASK-openwebui-import-source-snapshot` - WAL-safe read-only snapshot + manifest.
- [ ] S0.2 `TASK-openwebui-import-schema-detect` - table/column/shape feature detection.
- [ ] S0.3 `TASK-openwebui-import-redaction-boundary` - denylist + path redaction helpers.

**Risks / security notes:** Accidental mutation if not opened read-only; WAL inconsistency; path traversal if source path is user-supplied. Mitigate with readonly open, temp snapshot, and realpath confinement to selected source root.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S0)
- Data shape: `.tmp/research/openwebui-import-data-shape-2026-12-18.md`
- Loop-lore surface: `.tmp/research/openwebui-import-loop-lore-surface-2026-12-18.md`

## Amendment (2026-12-19, operator)

Keep the S0-S10 breakdown and the thin CLI runner. The runner already exists on branch `gap-closure-1219` (`src/integrations/openwebui-import/runner.ts`, `scripts/openwebui-import.ts`) and should land with that branch; do not replan it. The reader itself is shipped on dev (`source-reader.ts`); remaining S0 work here is the CLI entrypoint and AC hardening.
