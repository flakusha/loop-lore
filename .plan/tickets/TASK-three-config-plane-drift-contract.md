<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Three config plane drift contract

**Type:** TASK
**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-frontend-backend-integration
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** config, admin, settings, drift
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Pin the precedence and ownership contract across the three config planes — file/schema defaults, DB `system_config` (config-menu and admin/system-config writes), and per-user `users.settings` — including the three differently-named export surfaces and frontend-hardcoded defaults. Resolve drift so an operator can tell which plane a change landed in.

**Context:** `/api/admin/effective-config/export` merges file + DB with an `omitted` list; `/api/admin/system-config/export` exports persisted `system_config` rows only; `/api/settings/export` exports a user data ZIP. User settings are not represented by effective-config at all. Web defaults (`theme`, `locale`, `detailLevel`, `provider`, `maxTokens`, `temperature`, toggles) are hardcoded in `src/frontend/alpine/settings/index.ts` with no shared source of truth. Config-menu GET overlays persisted `system_config` onto catalog defaults; both admin PATCH surfaces validate through `validateEditableConfigValue` but have different key rules (`classifier_tag_vocabulary` special case on system-config).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] One document (or manifest note) states, per key/plane, source of truth, merge order and restart requirement; file-plane, system_config overlay, and user settings are distinguished explicitly.
- [ ] A targeted test asserts the merge behavior of `effective-config` against file + DB overlays, including secret omission, and asserts that user settings are not silently folded into that view.
- [ ] A targeted test pins the three export surfaces' semantics (persisted-only vs merged-with-omissions vs user ZIP) so a rename cannot imply false equivalence.
- [ ] Frontend settings defaults are either sourced from an existing schema/allowlist or pinned by a contract test that fails when backend defaults or constraints diverge; no second default table is added without an explicit owner.
- [ ] Doc text names all four affected routes: `config-menu`, `admin/system-config`, `admin/effective-config`, `settings`.

git issue: 911223c


## Evidence

- `.tmp/research/web-frontend-configurability-parity-2026-12-05.md:8-12` (routes and sources), `:69` (two write surfaces with different contracts), `:77` (export semantics), `:81-85` (defaults and merge drift).
- `src/routes/config-menu.ts`, `src/routes/admin/system-config.ts`, `src/routes/admin/effective-config.ts`, `src/routes/settings.ts`, `src/frontend/alpine/settings/index.ts`, `src/validation/schemas/settings.ts`.

## Related

- `TASK-config-surface-manifest-and-drift-gate.md` (umbrella), `TASK-config-menu-editability-catalog-contract.md` (catalog editability).
- `TASK-admin-system-config-class-driven-typed-binding-from-section-.md` (Done; endpoint unblocks typed binding, full Meta→widget rendering deferred).

## Non-goals

- No change to the runtime config loader, no migration of existing stored values, no new write endpoint.
- Not a redesign of user settings persistence.