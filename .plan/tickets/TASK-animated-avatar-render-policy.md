<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Animated avatar render policy

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, animation, frontend
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Shared `avatar-media` render helper (server partial + `avatarMedia()` Alpine factory) that
emits a still poster first and swaps to the animated original only when the slot allows
animation and `prefers-reduced-motion` is not set. Define the animation policy matrix per
slot (message avatar, character list, gallery grid, preview modal).

## Dependencies

V2.

## Acceptance Criteria

- [ ] `renderAvatarMedia` emits `<img src=thumb>` by default with the caller's alt text.
- [ ] Animated swap happens only for allowed slots (message avatar, preview modal) and only when motion is allowed.
- [ ] Reduced motion keeps the poster; no autoplay loop is injected.
- [ ] All avatar templates route through the helper (message bubble, character cards, gallery).
- [ ] Unit tests for still, animated+motion, animated+reduced-motion, and missing thumb.

## Migration ownership

None.

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V2
- Consumed by: V6, V11, S2, S4
- Sibling lane: epic-entity-image-select-generate

## Caveats

- **Accessibility**: alt text is required; decorative media uses an empty alt.
- **Performance**: never preload the animated original for a poster-only slot.
- **Partial failure**: a missing raw asset must leave the poster visible.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
