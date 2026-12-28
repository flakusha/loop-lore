<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Wardrobe binding error typing and location 403 schema

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-route-error-boundaries-1228p.md
**Related:** `TASK-federation-typed-reservation-rejections.md`, `TASK-emotion-avatar-typed-input-error.md`
**Tags:** wardrobe, locations, routes, errors, api
**Caveats:** typed 404 messages preserved verbatim; unexpected failures return static 500 and log server-side; OpenAPI 403/500 additions live in the regenerated gitignored spec; ticket-index sync deferred to post-merge

**Summary:**
Type the two expected `bindWardrobeItemInstance` refusals as
`WardrobeBindingError`, map only that to 404 and route every other throw
through `internalError` static 500; declare the reachable `403` response on
`GET .../locations/:locId`.

**Context:**
Plan slices S3 and S5 from `.tmp/intercom/PLAN-next-cycle-1228p.md`.
`bindWardrobeItemInstance` threw plain errors, so the POST bind route mapped
every throw to 404 and exposed raw DB/internal text; `GET .../locations/:locId`
reaches `requireWorldAccess` but its response map declared only 200 (plus
`routeSpec()`'s 401/404). Shares the `internalError` static-500 convention
with the federation and emotion-avatar typed-error slices. Ticket-index
reconciliation is deferred to post-merge (linked worktree; no `giwt sync` run).

**Acceptance Criteria:**

- [x] `WardrobeBindingError` exported and thrown for both domain refusals with
      the two message strings preserved verbatim
- [x] `src/routes/wardrobe-bindings.ts` catches only `WardrobeBindingError` for
      404; everything else logs via `internalError` and returns static 500
- [x] `500: ErrorResponse` added to the POST bind response map
- [x] `403: ErrorResponse` added to the `GET .../locations/:locId` response
      map (mirroring PUT)
- [x] Regression test forces an unexpected DB failure and asserts static 500
      with no driver/table text
- [x] Targeted tests, backend typecheck, api-doc-drift, dprint and eslint green

## Resolution

Shipped in `c43063c84d58aa4bb89feef725edcce801000659`
(`fix(wardrobe): scope binding 404 to domain errors, declare location 403`).
Root cause: plain-`Error` domain refusals were indistinguishable from DB
failures, and the route's catch-all returned 404 with raw `error.message`;
the locations GET route omitted a reachable 403 from its response map. Fixed
with typed `WardrobeBindingError` + typed-only 404, `internalError` static
500, and the declared 403 schema entry.

Verification (from `.tmp/intercom/FIXED-next-cycle-1228p-L3-wardrobe-locations.md`):
`bun test --isolate` across wardrobe-bindings, locations-routes and wardrobe
bindings service → 36 pass / 0 fail across 3 files; `bun run typecheck:backend`
exit 0; `bun run scripts/check/api-doc-drift.mjs` → no drift (955 paths);
dprint and eslint clean. Evidence:
`.tmp/intercom/FIXED-next-cycle-1228p-L3-wardrobe-locations.md`. Ticket-index
sync deferred to post-merge.