<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Avatar world scope schema

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, db, worlds
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Migration 055 (shared with V2): add nullable `world_id`, `location_id`, `persona_id` to
`character_avatars` with foreign keys and indexes, plus a partial unique index for the
default row per scope. Regenerate schema artifacts.

## Dependencies

V2 (same migration file).

## Acceptance Criteria

- [ ] Columns are nullable FKs to worlds/locations/personas with `on delete cascade`.
- [ ] Indexes support scope lookup (`actor_id, world_id, location_id, persona_id`).
- [ ] A partial unique index prevents duplicate identical scoped rows (exact shape documented in the ticket implementation).
- [ ] Existing rows keep NULL scope and resolve exactly as today.
- [ ] `db:sync-types` and `db:sync-manifest` regenerated.

## Migration ownership

V lane owns migration **055**.

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V2
- Consumed by: V8, V9, V10, V11, S7
- Sibling lane: epic-entity-image-select-generate (S-mig owns 056)

## Caveats

- **Migration**: additive only; no table rebuild.
- **Data races**: the partial unique index is the guard, not application code.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
