<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness discovered models selection

**Type:** TASK
**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-external-harness-acp
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** harness, models, admin-ui, read-only
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Resolve the "discovered but not selectable" gap: `GET /api/v1/harness/models` and the admin table show discovered models/capabilities, but there is no action to apply one to a profile/tier. Either wire selection through an existing validated write path or classify the table as diagnostic-only with an owner.

**Context:** `src/frontend/alpine/admin-harness-models.ts` reads the discovered-model endpoint; no POST/assign action is wired. `TASK-harness-model-discovery-ui-wiring-frontend-models-caller-cos.md` is Done for the *selector's* cost tiebreak over discovered models — that is runtime routing, not an operator choosing a model for a profile/tier. Filing a discovery ticket here would duplicate that work; this ticket is strictly about the operator selection affordance.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] Discovered-model rows are classified as diagnostic-only or selectable; if selectable, the target (profile + tier + concrete `provider/id`) is explicit in the acceptance test.
- [ ] Selection writes through the same validated profile path as `TASK-harness-profile-config-crud-surface.md` (no role aliases, known capability tags), or is deferred with a reason and owner in the manifest.
- [ ] A targeted test asserts a selected model is reflected in the effective settings view and that an invalid/alias model ID is rejected.
- [ ] The read-only table's existing cost/availability display is unchanged.


git issue: 0851a27

## Evidence

- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:72` (discovered models endpoint and UI table), `:99` (no selection action).
- `src/frontend/alpine/admin-harness-models.ts`, `src/routes/harness/models.ts`, `src/integrations/harness/profile-selector.ts`.

## Related

- `TASK-harness-model-discovery-ui-wiring-frontend-models-caller-cos.md` (Done; selector + cost tiebreak, not UI selection), `TASK-harness-profile-config-crud-surface.md`, `TASK-config-surface-manifest-and-drift-gate.md`.

## Non-goals

- No new model discovery/probe mechanism, no new cost comparator.
- No TUI model-selection surface in this ticket.