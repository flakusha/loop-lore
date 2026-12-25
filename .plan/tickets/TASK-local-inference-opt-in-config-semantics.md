<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Local inference opt-in config semantics

**Type:** TASK
**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-frontend-backend-integration
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** settings, local-only, config-semantics
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Decide and document whether `localInferenceOptIn` is a real user setting or a browser-local preference. Today it is read into UI state via `isLocalInferenceOptedIn()` but has no allowlist key and no persist call, so it looks configurable while surviving only in local state.

**Context:** `src/frontend/alpine/settings/general.ts` reads the flag into settings state; `SettingsUpdateAllowedKeys` has no `localInferenceOptIn`; `src/frontend/alpine/settings/index.ts` never saves it. The research calls this an implied local toggle that is not server-persisted config. Leaving it ambiguous invites a future UI control to write a key the server rejects, or a backend key that duplicates local state.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] A decision is recorded as `local_only` (browser-local preference with a named storage key and owner) or as a server-backed setting with an allowlist entry and validation — not both.
- [ ] The chosen disposition is represented in the config-surface manifest and asserted by a small targeted test (storage key/reader for local-only, or PATCH read-back for server-backed).
- [ ] The settings UI either gains a working toggle that persists through the chosen mechanism, or the flag is documented as diagnostic-only with no control; no dead control is left behind.
- [ ] Documentation states what happens across browsers/devices and on logout for the chosen mechanism.


git issue: 135fcf3

## Evidence

- `.tmp/research/web-frontend-configurability-parity-2026-12-05.md:61` (local-only flag in settings state), `:70` (implied setting, no persistence), `:110` (local-prefs separation rule).
- `src/frontend/alpine/settings/general.ts`, `src/frontend/alpine/settings/index.ts`, `src/validation/schemas/settings.ts`.

## Related

- `TASK-settings-api-only-keys-ui-parity.md`, `TASK-config-surface-manifest-and-drift-gate.md`.

## Non-goals

- No local-inference runtime/behavior change, no new inference provider work.
- No server setting added merely to mirror a browser preference.