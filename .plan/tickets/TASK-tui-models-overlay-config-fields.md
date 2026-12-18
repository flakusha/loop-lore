<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: TUI models overlay config fields

**Type:** TASK
**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-terminal-ui
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** tui, models, admin, partial-surface
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Close (or explicitly classify) the remaining model-role fields the TUI overlay cannot edit: `temperature`, `maxTokens`, capability registry and plugin toggles. The shipped F6 overlay shows resolved roles/sources and can assign/clear models, rescan and ping; the excluded fields are configurable through the same admin API.

**Context:** `TASK-tui-models-overlay.md` is Done and deliberately excluded these fields because they need free-text numeric entry and validation, not a list-plus-selection surface. `src/tui/models-overlay.ts` header comment restates the omission; `src/tui/models-api.ts` can load role overrides containing `temperature`/`maxTokens` but has no edit call. The gap is a declared partial surface, not a crash — the ticket exists so the exclusion is reviewed against the manifest rather than forgotten.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Each omitted field is classified in the config-surface manifest with a reason (`deferred` with owner, or `not_applicable` for TUI if the surface contract says list-only).
- [ ] If an edit path is added, it uses the existing `PUT /admin/model-roles/:role` schema with client-side numeric validation and a targeted test for invalid input, 403 degradation, and successful read-back.
- [ ] The overlay keeps its current role/source display and F6 binding; no destructive provider operation is added.
- [ ] No new admin route and no new TUI widget framework.


git issue: 365ad52

## Evidence

- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:22` (overlay capabilities and explicit omissions), `:43` (partial parity table), `:94` (non-exposed fields).
- `src/tui/models-overlay.ts`, `src/tui/models-api.ts`, `src/routes/admin/model-roles.ts`.

## Related

- `TASK-tui-models-overlay.md` (Done; defines the deliberate omissions and F6/F4 conventions), `TASK-config-surface-manifest-and-drift-gate.md`.

## Non-goals

- No capability registry implementation, no plugin toggles, no destructive provider operations in TUI.
- No changes to web admin model-role UI.