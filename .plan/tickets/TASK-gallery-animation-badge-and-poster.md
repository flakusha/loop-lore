<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Gallery animation badge and poster

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** gallery, frontend, animation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Gallery card animation badge and poster policy: animated images keep the still thumbnail
plus a visible badge; video assets show a play icon; the preview modal remains the place
where motion plays.

## Dependencies

V2; S1 (gallery card `action` option must be preserved).

## Acceptance Criteria

- [ ] Animated image cards render the still thumbnail with an "animated" badge.
- [ ] Video cards render a play icon and never autoplay in the grid.
- [ ] Badge is derived from persisted frame count, not a filename guess.
- [ ] The select-mode card (S1) keeps the same badge and returns the same asset payload.
- [ ] Tests: still, animated, video, and select mode.

## Migration ownership

None.

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V2, S1
- Related: V3
- Sibling lane: epic-entity-image-select-generate

## Caveats

- **Accessibility**: the badge has a text alternative; the play icon is labelled.
- **Performance**: no extra full-size fetch in the grid.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
