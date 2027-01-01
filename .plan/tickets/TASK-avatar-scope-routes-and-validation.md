<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Avatar scope routes and validation

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, api, validation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Extend the avatar CRUD/select/config routes and their TypeBox schemas: accept and validate
scope fields, support an explicit pin on select, let the world config route write world
scope, and return scope plus media facts in responses.

## Dependencies

V8.

## Acceptance Criteria

- [ ] Create/update avatar schemas accept optional `world_id`, `location_id`, `persona_id`, `outfit_id`, `is_primary`.
- [ ] Scope ownership is verified (caller must own or be able to use the world/location/persona).
- [ ] Select accepts an explicit avatar id (pin) and returns the resolved row with `scope`.
- [ ] World config route can persist a world-scoped default (not only the selection rule).
- [ ] Response rows include `scope`, `animated`, `thumbUrl`, `rawUrl`.
- [ ] Invalid or foreign scope returns 400/404, never 500.
- [ ] Route tests + OpenAPI regeneration.

## Migration ownership

None (uses 055 columns).

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V8
- Consumed by: V10, S4, S7
- Related: TASK-avatarconfig-priority-vs-weight-split-plus-sprite-pack-zip-i (config shape)

## Caveats

- **Authorization**: never trust a scope id from the body.
- **Backward compatibility**: existing bodies without scope keep working.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
