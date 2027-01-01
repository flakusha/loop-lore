<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Route Error Boundaries and Panel Accessibility (1228p)

**Overview:** Typed domain-error boundaries in route handlers (federation mesh reservations, emotion-avatar generation, wardrobe bindings), residual typed-Ctx cast removal, accessible error announcements on admin/world panels, and Python/Blender installation prerequisites.
**Status:** Done
**Status Note:** Shipped worktree-only in `tree/next-cycle-1228p` (branch `next-cycle-1228p`, base dev `f39ab36c5`); ticket-index sync is deferred to post-merge.
**Priority:** medium
**Effort:** Small
**Type:** Hardening Epic
**Tags:** routes, errors, federation, avatars, wardrobe, accessibility, docs

## Summary

Implementation wave for the error-boundary, typed-Ctx hygiene, panel
accessibility and installation-prerequisite slices planned in
`.tmp/intercom/PLAN-next-cycle-1228p.md` (S1, S2, S3, S4, S5, F1, D1).
Five signed commits on branch `next-cycle-1228p`; code shipped, plan-only
bookkeeping recorded in one separate commit. Ticket-index reconciliation is
deferred to post-merge because this is a linked worktree (no `giwt sync`
run here).

## Scope

- **S1 (L1):** Typed federation reservation rejections (`UntrustedPeerError`,
  `PeerCapacityError`, `PeerRequestError`) mapped by `instanceof`; unexpected
  failures log via `internalError` and return static 500 bodies; peer-work
  executor failures no longer echo raw `error.message`.
- **S2 (L2):** Typed `EmotionAvatarInputError` for expected emotion-avatar
  rejections; only that maps to curated 400, everything else logs and returns
  static 500.
- **S3 (L3):** Typed `WardrobeBindingError` for the two domain binding
  refusals; only that maps to 404, everything else logs and returns static 500.
- **S5 (L3):** `c43063c84` added a `403: ErrorResponse` entry to
  `GET .../locations/:locId`; the entry is unreachable (`handleGetLocation`
  routes through `requireWorldAccess`, which returns only `404` or `null`) and
  was removed from the response map.
- **S4 (L4):** Remove residual `(ctx as any)` / `(opts.database as any)` casts
  in seven route files using `requestAuth`, typed `ctx.params`/`ctx.body` and
  typed `database`.
- **F1 (L5):** Add `role="alert"` to six panel error nodes and use the localized
  fallback for `loadRankingOverrides` failures instead of raw `error.message`.
- **D1 (L5):** Document optional `python3` and `blender` (4.5.15) system-tool
  prerequisites and OS install rows in `docs/guide/installation.md`.

## Tickets

| Ticket | Slice | Commit | Subject |
| --- | --- | --- | --- |
| `TASK-federation-typed-reservation-rejections.md` | S1 | `80c5bc38b` | fix(federation): type reservation rejections, stop executor error leaks |
| `TASK-emotion-avatar-typed-input-error.md` | S2 | `eb6cb2998` | fix(avatars): return 400 only for emotion avatar input errors |
| `TASK-wardrobe-binding-error-typing-and-location-403.md` | S3, S5 | `c43063c84` | fix(wardrobe): scope binding 404 to domain errors, declare location 403 |
| `TASK-routes-residual-typed-ctx-casts.md` | S4 | `423f750a6` | refactor(routes): replace residual ctx and database any casts |
| `TASK-panel-error-alert-roles-and-install-prereqs.md` | F1, D1 | `069e18e40` | fix(a11y): announce panel errors; document python and blender prereqs |

## Key Integrations

- Federation: `src/federation/sharing.ts`, `src/routes/federation-mesh.ts`,
  `src/routes/federation-peer-work.ts`.
- Avatars: `src/characters/services/emotion-avatar-service/index.ts`,
  `src/routes/character-emotion-avatars.ts`, `src/routes/wardrobe-avatars.ts`.
- Wardrobe/locations: `src/characters/services/wardrobe/bindings.ts`,
  `src/routes/wardrobe-bindings.ts`, `src/routes/worlds/locations-routes.ts`.
- Route auth/DB boundary: `src/routes/http-utils/handler-context.ts`,
  `internalError` in `src/routes/http-utils/errors.ts`.
- Panels/docs: `src/components/{admin,world-edit,character}/...`,
  `src/views/world-detail.html`, `src/frontend/alpine/admin-models/ranking.ts`,
  `docs/guide/installation.md`.

## Dependencies

- No external blockers. Typed-error slices share the `internalError(log, op, error)`
  static-500 convention; no ordering dependency between them.

## Linked Tasks

- TASK-federation-typed-reservation-rejections — `80c5bc38b` S1
- TASK-emotion-avatar-typed-input-error — `eb6cb2998` S2
- TASK-wardrobe-binding-error-typing-and-location-403 — `c43063c84` S3 + S5
- TASK-routes-residual-typed-ctx-casts — `423f750a6` S4
- TASK-panel-error-alert-roles-and-install-prereqs — `069e18e40` F1 + D1