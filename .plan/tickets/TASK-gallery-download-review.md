<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Gallery item review affordance (download already shipped)

**Status:** Not Started
**Status Note:** 2026-12-11 — the gallery family is folded into the 1.0.0 release scope (it was ruled OUT of 1.0.0 in `TASK-decide-1-0-0-epic-scope-exclusions.md`). Re-scoped here to the review half only: the download half already shipped and is removed from scope.
**Priority:** High
**Effort:** Medium
**Type:** Feature Task
**Tags:** gallery, review, moderation, assets
**Epic:** epic-frontend-gallery
**Summary:** Per-item review affordance in the gallery grid and detail view — approve / flag / reject with a reason, reviewer identity recorded, and the review state visible as a badge.
**Context:** The download half of this ticket shipped already: the per-item download lives in `src/frontend/asset-preview.ts:181-199` (signed URL, `downloadAsset`), the single-asset route in `packages/assets/src/assets/controller.ts:306`, and the bulk paths in `src/routes/assets.ts:292` (batch) and `src/routes/assets.ts:350` (download-all). What is not shipped is the review affordance: there is no asset review state, route or badge anywhere in `src/` or `packages/` today. This ticket owns the user-facing review action and badge only; the persisted review state, the moderator queue surface and the permission gating are owned by `TASK-gallery-review-approval-queue.md`, so the two must not implement review state twice.
**Acceptance Criteria:**
- [ ] The gallery grid card and the asset detail view expose approve / flag / reject, with a required reason for flag and reject.
- [ ] The action calls the review endpoint owned by `TASK-gallery-review-approval-queue.md` and updates the badge in place, without a full grid reload.
- [ ] The reviewer identity (actor id) is sent with the action, and the badge renders the state returned by the server rather than an optimistic guess.
- [ ] Actors without the moderator permission see no review controls at all.
- [ ] No download affordance is added, changed or re-verified here — download is already shipped (citations above).
**Caveats:** Security (the user-supplied reason is escaped when rendered); authorization (control visibility mirrors the queue ticket's permission gate, so a half-shipped gate means a visible-but-rejected control); stale state (the badge renders the server state, never an optimistic local one); no new table is introduced by this ticket — the schema belongs to the queue ticket.
