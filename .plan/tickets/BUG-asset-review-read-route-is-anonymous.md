<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: asset review read route is anonymous and the admin queue takes unsanitized pagination

**Status:** Done
**Status Note:** verified present on dev 2026-12-14; fixed in worktree `tree/asset-review-auth-1214`, code in `src/routes/asset-reviews.ts` + `src/routes/asset-reviews.test.ts`.
**Priority:** High
**Acceptance Criteria:** see `## Acceptance Criteria` below.
**Effort:** Small
**Type:** Bug
**Tags:** assets, review, authorization, pagination
**Epic:** epic-frontend-gallery
**Related:** TASK-gallery-review-approval-queue.md, TASK-gallery-download-review.md
**Summary:** `GET /api/v1/assets/:id/review` serves the per-asset review record to anonymous callers while its approve / reject siblings are permission-gated, and `GET /api/v1/admin/asset-reviews` passes raw `Number(limit)` / `Number(offset)` and an `as any` `state` straight into the query.
**Context:** The asset-review slice (migration `045_asset_review_state`, `src/routes/asset-reviews.ts`, `packages/assets/src/assets/service/reviews.ts`) landed with the moderator gate on the three write routes but not on the read. The record it returns carries `reviewer_id`, the free-text `reason` and the state timestamps (`packages/assets/src/assets/service/reviews.ts:13-21`), so the ungated read discloses who flagged an asset and why. The same file's admin queue is the defect class fixed elsewhere in the repo for pagination (`.tmp/intercom/FIXED-bh2-04-pagination-1213e.md`): sanitize to an integer, clamp, default.

## Evidence (verified on dev `1479f3324`)

- `src/routes/asset-reviews.ts:50-53` — `GET ${prefix}/assets/:id/review` calls `getAssetReview(database, ctx.params.id)` with no `requireUserId` and no permission check; approve (`:20-23`) and reject (`:35-38`) both call `requireUserId` + a `can(..., "admin.character")` check first.
- `src/routes/v1/content-surface.ts:54` registers the routes under `/api/v1`, so the anonymous URL is `GET /api/v1/assets/:id/review`; no frontend consumer exists (`src/`, `docs/` greps find only the three POSTs in `docs/reference/api.md:345-347`).
- `src/routes/asset-reviews.ts:58-64` — `state: (q?.state as any) ?? "flagged"`, `limit: q?.limit ? Number(q.limit,) : 50`, `offset: q?.offset ? Number(q.offset,) : 0`. A non-integer, `NaN` or negative value reaches Kysely `.limit()` / `.offset()`; with the admin gate repaired and this handler otherwise unchanged, `?limit=2.5` and `?offset=-1` answer **500**, and `?state=bogus` answers **200 with an empty list** instead of a 400.
- Same guard, same file: `can(userId, "admin.character")` passes a **user id** where `can(role, permission)` expects a role (`src/users/permissions.ts:148-164`, `DEFAULT_PERMISSIONS` is keyed by `UserRole`), so the check is false for every real user id — approve, reject and the admin queue answer 403 even for an admin. The canonical role-aware guard is `requirePermissionUserId(ctx, permission)` (`src/routes/http-utils/auth-narrowing.ts:32-45`).

## Impact

Anonymous disclosure of reviewer identity and free-text moderation reasons for any asset id, a 500 on malformed pagination, a silently empty queue for a typo'd state filter, and a moderator surface that no admin can actually reach.

## Acceptance Criteria


git issue: 23a5195

- [x] `GET /api/v1/assets/:id/review` requires an authenticated caller **and** `admin.character`; anonymous answers 401, a non-admin answers 403, and neither body contains the record.
- [x] The permission check reads the caller's role (`requirePermissionUserId`), not the user id, on every gated handler in the file.
- [x] `limit` / `offset` are sanitized to integers (non-integer, `NaN` and negative fall back to the default; `limit` is capped) so no non-integer reaches `.limit()` / `.offset()`.
- [x] `state` is validated against the persisted review-state set (`none | flagged | approved | rejected`, `packages/assets/src/assets/service/reviews.ts:11`); an unknown value answers 400 instead of a silent empty list.
- [x] Colocated route tests cover the anonymous / non-admin / admin read, the four malformed pagination values and the unknown state.
- [x] `bun run typecheck:backend`, dprint and eslint clean on the touched files.

**Caveats:** The review record is intentionally admin-only here because no non-admin consumer exists today — a future non-admin surface must scope the returned fields rather than reopen the route. `state` values are validated against the service union, so a new persisted state must be added to the route's allowed set in the same change. Pagination defaults (50) and the cap (200) mirror the existing route precedents (`src/routes/admin/agent-actions.ts:24,68`).