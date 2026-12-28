<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Wardrobe binding error typing and location 403 schema

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-route-error-boundaries-1228p.md
**Related:** `TASK-federation-typed-reservation-rejections.md`, `TASK-emotion-avatar-typed-input-error.md`
**Tags:** wardrobe, locations, routes, errors, api
**Caveats:** typed 404 messages preserved verbatim; unexpected failures return static 500 and log server-side; OpenAPI 500 addition lives in the regenerated gitignored spec; the location GET 403 entry added in `c43063c84` was unreachable and has been removed; ticket-index sync deferred to post-merge

**Summary:**
Type the two expected `bindWardrobeItemInstance` refusals as
`WardrobeBindingError`, map only that to 404 and route every other throw
through `internalError` static 500.

**Context:**
Plan slice S3 from `.tmp/intercom/PLAN-next-cycle-1228p.md` (S5 originally
proposed a `403` on `GET .../locations/:locId`; that entry was added in
`c43063c84` and later removed as unreachable).
`bindWardrobeItemInstance` threw plain errors, so the POST bind route mapped
every throw to 404 and exposed raw DB/internal text. Shares the
`internalError` static-500 convention with the federation and emotion-avatar
typed-error slices. Ticket-index reconciliation is deferred to post-merge
(linked worktree; no `giwt sync` run).

**Acceptance Criteria:**

- [x] `WardrobeBindingError` exported and thrown for both domain refusals with
      the two message strings preserved verbatim
- [x] `src/routes/wardrobe-bindings.ts` catches only `WardrobeBindingError` for
      404; everything else logs via `internalError` and returns static 500
- [x] `500: ErrorResponse` added to the POST bind response map
- [x] Regression test forces an unexpected DB failure and asserts static 500
      with no driver/table text
- [x] Targeted tests, backend typecheck, api-doc-drift, dprint and eslint green

## Resolution

Shipped in `c43063c84d58aa4bb89feef725edcce801000659`
(`fix(wardrobe): scope binding 404 to domain errors, declare location 403`).
Root cause: plain-`Error` domain refusals were indistinguishable from DB
failures, and the route's catch-all returned 404 with raw `error.message`.
Fixed with typed `WardrobeBindingError` + typed-only 404 and `internalError`
static 500.

Correction: `c43063c84` also added `403: ErrorResponse` to the
`GET .../locations/:locId` response map. That entry is unreachable —
`handleGetLocation` calls `requireWorldAccess`, which returns only `404` or
`null` — so it was removed (the PUT map's 403 via `requireWorldOwner` is
unchanged).

Verification (from `.tmp/intercom/FIXED-next-cycle-1228p-L3-wardrobe-locations.md`):
`bun test --isolate` across wardrobe-bindings, locations-routes and wardrobe
bindings service → 36 pass / 0 fail across 3 files; `bun run typecheck:backend`
exit 0; `bun run scripts/check/api-doc-drift.mjs` → no drift (955 paths);
dprint and eslint clean. Evidence:
`.tmp/intercom/FIXED-next-cycle-1228p-L3-wardrobe-locations.md`. Ticket-index
sync deferred to post-merge.