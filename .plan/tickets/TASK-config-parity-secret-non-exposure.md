<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Config parity secret non-exposure

**Type:** TASK
**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-contract-and-config-tooling
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** security, secrets, config-manifest, tui, harness
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Make non-exposure a hard rule of the config-parity work: `tui.sessionToken` and harness profile `command`/`mcpServers[].env` arguments stay config-only; no manifest, catalog, admin view, queue form or log may render their values.

**Context:** `tui.sessionToken` is a bearer credential consumed silently at startup (absence = anonymous). Harness profile commands and MCP server env entries may carry tokens or secret-bearing args. The research on all three surfaces recommends key-name/location-only manifests and notes that `effective-config` omits secret-like keys while `system-config` export redacts them — but config-menu GET has no per-key secret marker beyond schema metadata, and the TUI/harness check proposal must not become a value dump.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] The manifest schema forbids values: entries carry key paths and classifications only; a test rejects a manifest row containing a value-shaped field.
- [ ] `tui.sessionToken` is classified `config-only`/`not_applicable` for all UI surfaces and is asserted absent from config-menu catalog values, effective-config export and any new check output.
- [ ] Harness profile `command` and `mcpServers[].env` are marked secret-bearing; the effective settings view shows metadata/availability but never argument or env values, and a targeted test pins that.
- [ ] Any new queue/enqueue or profile-edit form rejects user-supplied token fields rather than forwarding them.
- [ ] No secret value appears in logs produced by the new checks or tests (use synthetic placeholders).

git issue: 29e1c35

- [ ] Existing redaction helpers (`isSecretConfigKeyName`, admin config redaction) are reused; no second redaction implementation.

## Evidence

- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:31` (`tui.sessionToken` is a bearer credential), `:96` (config-only secret), `:147` (manifest stores key names only), `:160-161` (harness secret-bearing fields).
- `.tmp/research/web-frontend-configurability-parity-2026-12-05.md:86` (redaction inconsistency risk), `:145` (schema freshness prior art).
- `packages/core/src/config/sections/tui.ts`, `src/integrations/harness/admin-settings.ts`, `src/routes/admin/effective-config.ts`.

## Related

- `TASK-config-surface-manifest-and-drift-gate.md`, `TASK-harness-profile-config-crud-surface.md`, `TASK-admin-system-config-class-driven-typed-binding-from-section-.md` (Done; secret-redaction precedent).

## Non-goals

- No credential rotation UX, no login flow for TUI, no changes to bearer-auth behavior.
- Not a general secret-storage redesign.