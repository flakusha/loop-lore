<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Gallery review & approval queue (persisted state + moderator surface)

**Status:** Not Started
**Status Note:** 2026-12-11 — folded into the 1.0.0 release scope (was ruled OUT of 1.0.0 in `TASK-decide-1-0-0-epic-scope-exclusions.md`). Scoped concretely for 1.0.0: persisted review state, moderator actions, and the queue surface. The user-facing review action and badge are owned by `TASK-gallery-download-review.md`.
**Priority:** High
**Effort:** Large
**Type:** Feature Task
**Tags:** gallery, review, moderation, queue, assets
**Epic:** epic-frontend-gallery
**Related:** FEAT-in-chat-asset-preview-linkage-side-panel, BUG-gallery-openAssetPreview-context-safety
**git issue:** 69e421f
**Summary:** Persisted per-asset review state (flag / approve / reject), moderator-only approve and reject actions, and a moderator review queue over flagged assets.
**Context:** Gallery has many tickets and asset linkage is covered (FEAT-in-chat-asset-preview-linkage-side-panel), but the review path does not exist yet: there is no asset review state, table, route or moderator surface anywhere in `src/` or `packages/` — the only approval flow in the codebase is character creation (`src/routes/characters/approval.ts`), a different domain. 1.0.0 therefore needs the state model, the actions and the queue; the per-item control that calls these actions is the badge/action UI in `TASK-gallery-download-review.md`, and the two tickets must not each add a review table.
**Acceptance Criteria:**
- [ ] A persisted per-asset review state (none / flagged / approved / rejected) with reviewer id, reason and timestamp, in a new table added by an additive migration.
- [ ] A report/flag action on an asset, callable by any user who can see the asset.
- [ ] Moderator-only approve and reject endpoints, gated by an existing permission (for example `admin.character`) through `can()` (`src/users/permissions.ts`).
- [ ] A moderator queue view listing flagged assets, filterable by state, oldest first, with paging.
- [ ] Every flag / approve / reject is written to the application log with asset id, actor id and resulting state.
- [ ] The per-item review action and badge that call these endpoints are delivered by `TASK-gallery-download-review.md`, not here.
**Caveats:** Authorization (moderator endpoints are permission-gated; the queue must not leak assets the moderator cannot otherwise see); migration (additive only — existing assets default to "no review state"); partial failure (a flag that succeeds while the badge lags is acceptable, a flag that silently fails is not); the reason is user-supplied free text and must be escaped wherever it is rendered; a user may flag many assets, so the number of open flags per asset needs a cap.
