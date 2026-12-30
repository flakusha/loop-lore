<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness admin enable boot runtime footgun

**Type:** BUG
**Status:** In Progress
**Priority:** medium
**Effort:** Small
**Epic:** epic-external-harness-acp
**Created:** 2026-12-05
**Updated:** 2026-12-30
**Author:** config-parity-1205 lane
**Branch:** next-1230z
**Tags:** harness, boot, admin-ui, footgun
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** The admin Harness enable toggle can flip the live store but cannot revive a runtime that was never composed at boot (file `harness.acp.enabled = false`). Make this dependency visible and fail clearly instead of implying a live enable.

**Context:** `initHarnessRuntime` sets `runtime = acp.enabled ? createHarnessRuntime(...) : null`, while `profile-selector.ts` consults the admin store when seeded and `admin-settings.ts` persists `harness.acp.enabled` into `system_config`. Boot seeds file config into the store and calls `applyStoredHarnessSettings` (`src/server/start.ts`). Result: file-off + admin-on yields an enabled-looking UI with no runtime, so dispatch never starts; file-on + admin-off is a genuine live gate.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [x] The admin settings view distinguishes "file-config enabled at boot" from "admin live override", and shows an explicit restart-required state when the runtime was not composed. — `settings-view.ts:130-137` returns `bootEnabled`, `runtimeComposed`, `restartRequired`; `runtime.ts:610-617` exposes `isHarnessRuntimeComposed()`; `admin-harness-panel.html:262-267` shows `config.requiresRestart` when `harnessRestartRequired`.
- [x] Enabling via admin when no runtime exists returns a clear, actionable response (or a UI warning) instead of silent success; no attempt to synthesize a runtime from stale file state. — `index-settings.ts:113-120` logs a diagnostic and returns the view with `restartRequired: true`; no `initHarnessRuntime`/recompose call; frontend warning wired via `applySettings` (`admin-harness-profile-crud.ts:36-38`).
- [x] A targeted test covers both orderings (file-off/admin-on and file-on/admin-off) using the existing admin-settings/runtime seams, without spawning a real ACP child. — `settings-view.test.ts` (file-off/admin-on, file-on/admin-off), `index.test.ts` (PUT enable boot-disabled without runtime; PUT disable boot-composed live), `runtime.test.ts`, `admin-harness-settings.test.ts`.
- [x] The restart requirement is documented in the manifest alongside `harness.acp.enabled` and profile fields. — `packages/core/src/config/sections/harness/meta.ts` describes boot/restart semantics for `enabled` and profile fields; regenerated `schemas/config.harness.schema.json`, `schemas/loop-lore-config.schema.json`, `schemas/loop-lore-config.toml.schema.json`, `schemas/env.schema.json` (`schemas:check` up to date).
- [x] No secret value is logged in the diagnostic. — `index-settings.ts:114-117` logs only a constant message and `{ restartRequired: true }`.

git issue: 73efaa9


## Evidence

- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:67` (admin toggle + boot override), `:80-84` (composition gated by file config; practical consequence), `:101` (footgun), `:159` (restart semantics).
- `src/integrations/harness/runtime.ts`, `src/integrations/harness/admin-settings.ts`, `src/integrations/harness/profile-selector.ts`, `src/server/start.ts`, `src/frontend/alpine/admin-harness-settings.ts`.

## Related

- `TASK-harness-profile-config-crud-surface.md`, `BUG-admin-settings-overrides-never-reach-the-harness-dispatch-gu.md` (Done; related override-plumbing bug), `TASK-config-surface-manifest-and-drift-gate.md`.

## Non-goals

- No hot-reload/runtime-recomposition implementation in this ticket.
- No change to the ACP transport or selector policy.

## Resolution

Implemented in worktree `tree/next-1230z` (branch `next-1230z`) as commit `fe1e44b113` (`fix(harness): surface boot runtime state and restart need`, GPG signed), not yet landed/finalized (no rebase/push/tag). The boot file flag (`bootEnabled`) and runtime composition (`runtimeComposed`) are now distinct from the admin override (`enabled`); `restartRequired` is `enabled && !runtimeComposed`, so file-off/admin-on surfaces the restart warning and file-on/admin-off stays a live disable. PUT enable remains persisted without synthesizing a runtime and returns `restartRequired: true` with a secret-free warning log. Evidence: `.tmp/intercom/FIXED-next-1230z.md`; targeted verification `bun test --isolate` on the six harness suites = 196 pass / 0 fail, `schemas:check` up to date, `check:config-surface` 275 keys derived, plus lane typecheck/size/dprint/eslint evidence.