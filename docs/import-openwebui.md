<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# OpenWebUI import (operator notes)

OpenWebUI data is an **import source**, not a loop-lore database.

## Hard rules

- **Never restore an OpenWebUI DB into loop-lore.** Do not use
  `POST /api/admin/db/restore` or `restoreDbBackup()` with `webui.db` (or any
  OpenWebUI snapshot). `restoreDbBackup()` validates SQLite snapshots and will
  refuse OpenWebUI schema signatures (`alembic_version` plus OpenWebUI tables
  such as `chat_message` / `chat` / `auth`) with an actionable "use OpenWebUI
  extractor" error.
- **Never copy `webui.db` into the loop-lore data dir.** OpenWebUI schema is
  Alembic-managed and incompatible with loop-lore migrations/snapshots.
- **No vector DB import.** Do not import `vector_db/*` or embedding caches.
  Embeddings are model-specific; rebuild them in loop-lore after import.
- **No secrets/auth/config credential import.** Deny by default: `auth.password`,
  user sensitive auth fields, `api_key`, `oauth_session`, `auth_session`,
  MFA/session stamps, and secret-bearing `config` keys (API keys, tokens,
  passwords, secrets, cookies, credentials, sessions). Tool/function source is
  inventoried only — never auto-imported or executed.
- **WAL-safe snapshot required.** Read from a consistent SQLite snapshot
  (`VACUUM INTO` temp copy). Never write to the source directory; never copy a
  live `webui.db` without its WAL/SHM pair.

## Flow

1. Point the extractor at an OpenWebUI source root (or `webui.db`).
2. S0 creates a WAL-safe read-only snapshot and emits a redacted manifest
   (schema/features/counts/warnings) with `skippedSecrets` (denied-secret table
   rows + denied config keys detected at the read boundary; values never emitted).
3. Downstream extractors (S1-S8) consume the snapshot read-only and emit
   import bundles/manifests; guardrails keep denylisted data out of outputs.
4. Review the import report/manifests before applying data to loop-lore.

## Detection / guardrails

- Restore-guard detection: `detectOpenWebUiRestoreTarget()` /
  `assertNotOpenWebUiRestoreTarget()` in
  `src/integrations/openwebui-import/restore-guard.ts` (also enforced by
  `src/db/backup-restore.ts`).
- Read-boundary denylist: `src/integrations/openwebui-import/redaction.ts`.
- Source snapshot/manifest: `src/integrations/openwebui-import/source-reader.ts`.
- Guardrail tests: `src/integrations/openwebui-import/guardrails.test.ts` and
  `src/integrations/openwebui-import/restore-guard.test.ts`.