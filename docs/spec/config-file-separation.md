<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Config File Separation Specification

Status: Implemented — domain config files active. Epic: `.plan/epics/epic-config-file-separation.md` (authoritative for details).

## Implemented

- Monolithic `config.toml`/`config.yaml` split into per-domain files in `configs/` named `config.<domain>.toml`: server (`[server]`, `[server.tls]`), database (`[db]`), assets, logging, tui, docs, auth (`[auth]`, `[ageGate]`), transport, messages, nsfw, generation, byokey (`[byoKey]`), encryption, headers.
- Loading order (lowest → highest): `config.default.*` (committed) → `config.*` (monolithic, backward compatible) → domain files `configs/config.<domain>.toml` → `config.local.*` (gitignored) → `env.*` → environment variables.
- Each domain has a JSON schema in `schemas/` (`config.<domain>.schema.json`).
- Source: `loadDomainConfigs()` in `src/config/load.ts`; schema generator `src/config/generate-domain-schemas.ts`; tests `src/config/domain-configs.test.ts`.

## Notes

- Domain configs override the monolithic file; local config and env vars still override them.
- First-boot promotion (`packages/core/src/config/load/first-boot.ts`) writes only generated PII secrets to the gitignored `config.local.yaml` (chmod 0600), not a full schema snapshot. On later boots `upgradePromotedConfig()` adds promotion-owned keys introduced by a newer binary: a missing promoted key is the version-bump signal (no persisted schema-version field), new lines are appended so comments and operator values stay byte-identical, and a failed atomic write is logged while the original file stays usable. Renames need an explicit `CONFIG_KEY_MIGRATIONS` entry; unknown keys are never touched.

## Epics

- `.plan/epics/epic-config-file-separation.md` (Complete)
