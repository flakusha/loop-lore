<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: World and location image columns

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-entity-image-select-generate
**Tags:** db, assets, worlds
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Select/generate lane (S). Epic: epic-entity-image-select-generate (parent: epic-multimodal-asset-reuse).

## Scope

Migration 056: add nullable `image_asset_id` to `worlds` and `locations`, referencing
`assets(id)` with `on delete set null`; accept and validate it in the world/location update
routes. Generated artifacts regenerated.

## Dependencies

None for the schema itself (can land before S5). Re-check the migration prefix first.

## Acceptance Criteria

- [ ] Migration **056** adds `worlds.image_asset_id` and `locations.image_asset_id` (nullable FK, on delete set null).
- [ ] Update routes accept the field, verify asset visibility, and allow clearing it.
- [ ] Invalid/foreign asset ids are rejected with 4xx.
- [ ] `db:sync-types` and `db:sync-manifest` regenerated.
- [ ] Tests: set, clear, foreign asset rejected.

## Migration ownership

S lane owns migration **056**. V lane owns 055 (see V2/V7); the current max prefix was 054 at filing time.

## Cross-links

- Epic: epic-entity-image-select-generate
- Consumed by: S5, S6
- Sibling migration: 055 (V lane)

## Caveats

- **Authorization**: asset visibility must be checked before linking.
- **Rollback**: additive nullable columns only.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
