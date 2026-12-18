<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Config menu editability catalog contract

**Type:** TASK
**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-frontend-backend-integration
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** config-menu, catalog, validation, tests
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Make the config menu's advertised-vs-editable contract explicit: every `EDITABLE_KEY_MAP` target and `STANDALONE_KEYS` entry appears in the catalog as editable and has a validation path; all other schema fields are visibly read-only and cannot be written through the menu.

**Context:** `config.html` presents one panel per catalog section and `buildAdminSections()` includes every schema section/property, but only keys in `EDITABLE_KEY_MAP`/`STANDALONE_KEYS` are `editable: true`. `config-menu-editable-keys.test.ts` pins only four keys (`autoroute_scenario`, `model_roles`, `lore_token_budget`, `memory_token_budget`) plus a few negatives; the remaining mapped keys (auth/session/max_upload_size_bytes/log_retention/archive_retention/moderation standalones/wardrobe_loadout_bridge/default_provider/default_model, etc.) are not similarly pinned. Keys are flat snake_case, not dotted paths, so one shared namespace serves both catalogs.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Extend the existing config-menu contract tests (no new framework) so every current `EDITABLE_KEY_MAP` target and `STANDALONE_KEYS` key is asserted present and `editable === true` in the admin catalog.
- [ ] Every editable admin field is asserted to have a known validation path via `validateEditableConfigValue` or an explicit standalone exemption; an unmapped editable control fails the test.
- [ ] A negative test asserts that a schema-only field stays read-only and cannot be written through config-menu PATCH.
- [ ] The user catalog round-trips with `SettingsUpdateAllowedKeys`: a user-catalog field without an allowlist key fails, and an allowlist key without a catalog entry must be explicitly classified (API-only or UI-elsewhere) rather than silently passing.
- [ ] The test runs in the ordinary bun test path with stable output and no network.

git issue: c120fdb


## Evidence

- `.tmp/research/web-frontend-configurability-parity-2026-12-05.md:68-69` (read-only catalog vs narrow editability), `:83-85` (mapping drift and the four pinned keys), `:93-105` (minimal contract-test proposal).
- `packages/core/src/config/sections/menu.ts`, `menu-data.ts`; `src/routes/config-menu-editable-keys.test.ts`; `src/routes/config-menu.ts`.

## Related

- `TASK-config-surface-manifest-and-drift-gate.md`, `TASK-three-config-plane-drift-contract.md`, `TASK-settings-api-only-keys-ui-parity.md`.

## Non-goals

- No new editable keys, no change to which fields are editable, no dedicated admin form per section.
- Not a rewrite of the generic config menu UI.