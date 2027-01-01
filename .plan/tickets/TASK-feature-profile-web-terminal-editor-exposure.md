<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Feature profile web terminal editor exposure

**Type:** TASK
**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-frontend-backend-integration
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** features, web, terminal, editor, config-ui
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Close two "config exists, no web control" gaps: `features.profile` (`full`/`business-only`/`rpg-chat-only`/`local-only`/`relay-only`) and `web.editor` / `web.terminal.enabled` / `web.terminal.allowRemote`. For each, either expose a guarded admin control or record a reviewed non-web disposition with owner and restart semantics.

**Context:** The feature profile is part of `createConfigSchema()` and resolved through a fixed `FEATURE_MATRIX` (`src/features/resolve.ts`), but there is no menu-data editable mapping and no dedicated admin panel. The web section already exists in the backend (`src/config/sections/web.ts`) and its terminal route and open-in-editor links are wired from `alpine-init.ts`; the config values themselves have no web toggle. `TASK-web-editor-config-section-plus-bun-floor-web-editor-web-term.md` is Done for registering the config section — this ticket is about *operator visibility/control*, not re-registering it. Changing either area is restart-sensitive, so any UI must say so rather than implying a live apply.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] `features.profile` has a documented surface decision; if exposed, the admin control uses the existing profile enum and resolver with an explicit "requires restart" notice and a targeted test.
- [ ] `web.editor`, `web.terminal.enabled` and `web.terminal.allowRemote` are enumerated in the manifest with per-key dispositions and restart requirements; `allowRemote` is treated as security-sensitive and never exposed to non-admin scopes.
- [ ] The config menu or settings page does not claim live application for keys that are read only at boot; the UI wording is pinned by a targeted assertion (or its absence is documented).
- [ ] Existing browser terminal/editor behavior is unchanged when the config values are untouched.


git issue: 3f88684

## Evidence

- `.tmp/research/web-frontend-configurability-parity-2026-12-05.md:41` (feature profile read-only, no UI), `:47` (web section read-only while behavior exists), `:73-75` (implied-configurability gaps), `:81-87` (restart/redaction drift risks).
- `packages/core/src/config/schema/features.ts`, `src/features/resolve.ts`, `packages/core/src/config/sections/web.ts`, `src/frontend/alpine-init.ts`.

## Related

- `TASK-web-editor-config-section-plus-bun-floor-web-editor-web-term.md` (Done; config section registered), `TASK-config-surface-manifest-and-drift-gate.md`, `TASK-config-parity-secret-non-exposure.md`.

## Non-goals

- No new feature flags, no change to `FEATURE_MATRIX`, no terminal/PTY implementation, no default-frontend switch.
- No egui settings work.