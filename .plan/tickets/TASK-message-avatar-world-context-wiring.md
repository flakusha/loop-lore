<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Message avatar world context wiring

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, chat, performance
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Guarantee `worldId` and `locationId` reach `selectAvatar` on the message path and that the
resolved row (scope, avatar asset id) is returned to the message renderer. Avoid per-message
N+1 resolution.

## Dependencies

V8.

## Acceptance Criteria

- [ ] Chat message rendering passes the chat's world id and the current location id when known.
- [ ] Missing context falls back exactly as today (no throw).
- [ ] Resolved rows carry scope; the template prefers the server result and only then runs the client emotion walk.
- [ ] Resolution is batched per message list, not one query per message.
- [ ] Tests for world-scoped, global, and no-context messages.

## Migration ownership

None.

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V8
- Related: V9, TASK-character-world-data-separation
- Sibling lane: epic-entity-image-select-generate

## Caveats

- **Performance**: batch by (actor, scope) and memoize within one render.
- **Stale state**: a moved message must re-resolve, not reuse a cached avatar from another world.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
