<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK-openwebui-import-s9-guardrails: OpenWebUI import guardrails (deny secrets/vectors/restore)

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-chat-app-import
**Tags:** import, openwebui, security, guardrails, p0
**Summary:** Enforce deny-by-default rules across all OpenWebUI import slices: no auth/config secrets, no vector DB import, no OpenWebUI DB restore into loop-lore.

**Context:** Plan source: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S9). Applies to S0-S8 and S11. OpenWebUI DB contains secret-bearing tables/keys (`auth.password`, `api_key`, `oauth_session`, `auth_session`, `config.openai.api_keys`, web-search tokens/passwords). Vector DB is model-specific (384-dim cosine) and must be rebuilt, not imported.

**Scope:**

- Denylist tables/columns/keys at read boundary; allowlist required per new entity type.
- Manifest/report includes counts of skipped sensitive items.
- Vector dirs and cache are never import sources.
- OpenWebUI DB accepted only by extractor, never by restore endpoint/flow.
- Tests in importer modules proving denylisted fields never appear in emitted bundles/manifests.

**Non-goals:** No "secret import mode"; no partial password migration.

**Acceptance Criteria:**

- [ ] Automated tests prove denylisted fields never appear in emitted bundles/manifests.
- [ ] Import report includes counts of skipped sensitive items.
- [ ] Documentation/runbook states "no DB restore" and "no vector import".
- [ ] Denylist covers at minimum: `auth.password`, `user` sensitive auth fields, `api_key`, `oauth_session`, `auth_session`, MFA/session stamps, secret-bearing `config` keys, `vector_db/*`, `webui.db*` as restore target.

git issue: a20aa5e


**Sub-tasks (plan breakdown):**

- [ ] S9.1 `TASK-openwebui-import-denylist-tests` - guardrail tests + manifest counters.

**Risks / security notes:** Over-redaction loses non-secret config; under-redaction leaks secrets. Prefer under-import.

**References:**

- Plan: `.tmp/intercom/PLAN-openwebui-import-1218.md` (S9)
- `src/db/backup-restore.ts` (incompatible restore path - do not reuse)
- `src/config/`
