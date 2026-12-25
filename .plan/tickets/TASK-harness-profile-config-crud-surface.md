<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness profile config CRUD surface

**Type:** TASK
**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-external-harness-acp
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** harness, acp, config, admin-ui
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Resolve the harness profile parity gap: the schema is rich (`command`, tiers/models/capabilities, strategy, flavor, transport, limits, health, sandboxRoot, protocolVersion, mcpServers, additionalDirectories, mode, file ToS) but there is no admin write path — profiles are file-config and restart-only, and the web view is read-only.

**Context:** `PUT /api/v1/harness/settings` accepts only `enabled`, `acknowledgements`, and `repoAccessEnabled`; `settings-view.ts` decorates file-config profiles with effective acks/availability. `initHarnessRuntime` composes the runtime at boot from file config, and no hot-reload path was observed. Operators see profile rows and badges but cannot create, edit or delete a profile from web or TUI. This is a design decision to make explicit: either add a validated CRUD surface with restart warnings, or classify profiles as file-only with an owner and document the restart requirement on the read-only view.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] A decision is recorded per profile field group: admin-editable (with validation and audit) or file-only/restart-required (with reason and owner), represented in the config-surface manifest.
- [ ] If CRUD is chosen, writes go through the existing harness admin settings contract with the same validators as file config (concrete `provider/id` model IDs, known tiers/capabilities, unique non-empty commands, absolute `additionalDirectories`, sandboxRoot containment), and reject unknown fields.
- [ ] The admin view states which fields are live overrides and which are file facts requiring restart; the distinction is covered by a targeted test of the view model.
- [ ] No secret-bearing `command` argument or `mcpServers[].env` value is echoed by any read surface (see `TASK-config-parity-secret-non-exposure.md`).
- [ ] Existing enable/ToS/repoAccess flows remain unchanged.

git issue: 826f81c


## Evidence

- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:56-61` (schema fields and validation), `:65-76` (API/UI/TUI matrix), `:78-84` (restart-required vs live-applied), `:97` (no admin write surface), `:100` (mixed view semantics).
- `packages/core/src/config/schema/harness.ts`, `packages/core/src/config/sections/harness.ts`, `src/routes/harness/settings-view.ts`, `src/integrations/harness/admin-settings.ts`, `src/frontend/alpine/admin-harness-settings.ts`.

## Related

- `TASK-harness-admin-enable-boot-runtime-footgun.md`, `TASK-config-parity-secret-non-exposure.md`, `TASK-config-surface-manifest-and-drift-gate.md`.
- `TASK-optional-dep-packaging.md` (availability surface decision; useful precedent for uncomposed runtime).

## Non-goals

- No new ACP transport or flavor implementation; `strategy` remains `failover` and `transport` remains `acp` unless separately pulled.
- No runtime hot-reload implementation in this ticket; restart semantics are documented, not removed.