<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Entity image provenance links

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-entity-image-select-generate
**Tags:** assets, provenance, db
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Select/generate lane (S). Epic: epic-entity-image-select-generate.

## Scope

Provenance: ensure `asset_links` rows exist for picked/generated character avatars and
world/location images, unlink on clear, and make the write transactional (respect
`BUG-avatar-service-crud-non-atomic`).

## Dependencies

S2, S5, S6.

## Acceptance Criteria

- [ ] Picking or generating links the asset to the entity (correct `AssetLinkEntity` member and label).
- [ ] Clearing or replacing unlinks the previous link without deleting the asset.
- [ ] Link + entity update are one transaction (or a documented compensating action).
- [ ] Duplicate links are impossible (idempotent).
- [ ] Tests: link, replace, clear, duplicate.

## Migration ownership

None.

## Cross-links

- Epic: epic-entity-image-select-generate
- Depends on: S2, S5, S6
- Related: `src/db/enums-content.ts:74-90` (`World`, `Location` members exist), `TASK-character-avatar-gallery-binding` (Done)

## Caveats

- **Data races**: two saves of the same entity must not create duplicate links.
- **Partial failure**: if the entity update fails, the link must roll back.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
