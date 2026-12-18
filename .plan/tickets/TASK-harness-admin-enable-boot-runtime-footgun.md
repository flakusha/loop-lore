<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness admin enable boot runtime footgun

**Type:** BUG
**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-external-harness-acp
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** harness, boot, admin-ui, footgun
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** The admin Harness enable toggle can flip the live store but cannot revive a runtime that was never composed at boot (file `harness.acp.enabled = false`). Make this dependency visible and fail clearly instead of implying a live enable.

**Context:** `initHarnessRuntime` sets `runtime = acp.enabled ? createHarnessRuntime(...) : null`, while `profile-selector.ts` consults the admin store when seeded and `admin-settings.ts` persists `harness.acp.enabled` into `system_config`. Boot seeds file config into the store and calls `applyStoredHarnessSettings` (`src/server/start.ts`). Result: file-off + admin-on yields an enabled-looking UI with no runtime, so dispatch never starts; file-on + admin-off is a genuine live gate.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] The admin settings view distinguishes "file-config enabled at boot" from "admin live override", and shows an explicit restart-required state when the runtime was not composed.
- [ ] Enabling via admin when no runtime exists returns a clear, actionable response (or a UI warning) instead of silent success; no attempt to synthesize a runtime from stale file state.
- [ ] A targeted test covers both orderings (file-off/admin-on and file-on/admin-off) using the existing admin-settings/runtime seams, without spawning a real ACP child.
- [ ] The restart requirement is documented in the manifest alongside `harness.acp.enabled` and profile fields.
- [ ] No secret value is logged in the diagnostic.

git issue: 73efaa9


## Evidence

- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:67` (admin toggle + boot override), `:80-84` (composition gated by file config; practical consequence), `:101` (footgun), `:159` (restart semantics).
- `src/integrations/harness/runtime.ts`, `src/integrations/harness/admin-settings.ts`, `src/integrations/harness/profile-selector.ts`, `src/server/start.ts`, `src/frontend/alpine/admin-harness-settings.ts`.

## Related

- `TASK-harness-profile-config-crud-surface.md`, `BUG-admin-settings-overrides-never-reach-the-harness-dispatch-gu.md` (Done; related override-plumbing bug), `TASK-config-surface-manifest-and-drift-gate.md`.

## Non-goals

- No hot-reload/runtime-recomposition implementation in this ticket.
- No change to the ACP transport or selector policy.