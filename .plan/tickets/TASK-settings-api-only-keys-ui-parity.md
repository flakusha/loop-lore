<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Settings API-only keys UI parity

**Type:** TASK
**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-frontend-backend-integration
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** settings, api, ui-parity, custom-instructions
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Classify and close the settings keys the API accepts but the settings page does not expose: `customInstructions` and `comfyUiModels`. Either add a control or record a reviewed API-only/UI-elsewhere disposition with an owner, so the allowlist is not an undeclared second config surface.

**Context:** `SettingsUpdateAllowedKeys` allows `customInstructions` (server validates string <= 5000 or null) and `comfyUiModels` (strict `isValidComfyUIModelSettings` validation), but neither appears in `src/frontend/alpine/settings/index.ts` state or `types.ts`. Admin local-model/ComfyUI flows exist elsewhere; that is a hypothesis to verify, not evidence of user-facing parity. The generic allowlist is closed, so omission from the UI is a classification decision, not an accident of mass assignment.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] `customInstructions` is traced through the settings page: either a visible, persisted control exists, or an explicit `API-only` disposition with owner and reason is recorded in the config-surface manifest.
- [ ] `comfyUiModels` is traced the same way, including whether the admin local-models/ComfyUI flows actually cover its user-setting semantics.
- [ ] A contract test asserts each of the two keys is classified; an unclassified allowlist key fails.
- [ ] If a control is added, it uses the existing settings PATCH path and validation (`src/validation/schemas/settings.ts`), and a targeted test covers save/read-back without touching unrelated settings.
- [ ] No secret value is rendered or logged by the new surface.

git issue: 85832df


## Evidence

- `.tmp/research/web-frontend-configurability-parity-2026-12-05.md:57` (`customInstructions` allowlisted, no field evidenced), `:59` (`comfyUiModels` accepted, no control), `:71-72` (implied-configurability gaps), `:101-102` (allowlist/catalog classification rule).
- `src/routes/settings.ts`, `src/validation/schemas/settings.ts`, `src/frontend/alpine/settings/index.ts`, `src/frontend/alpine/settings/types.ts`.

## Related

- `TASK-two-tier-custom-instructions.md` (feature-level steering; not the settings-page control), `TASK-config-menu-editability-catalog-contract.md`, `TASK-config-surface-manifest-and-drift-gate.md`.

## Non-goals

- No new backend setting key, no relaxation of the allowlist, no changes to the two-tier custom-instructions feature.
- No ComfyUI workflow/model-discovery implementation.