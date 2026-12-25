<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Detect animated image frames

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, animation, assets
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Extend `ImageMetadata` (`packages/assets/src/assets/metadata.ts:14-21`) with `frames` and
`durationMs` for GIF, APNG and animated WebP; stills report 1 frame. Header-only parsing.

## Dependencies

None. Parallel-safe with S1 and S3.

## Acceptance Criteria

- [ ] `detectImageMetadata` reports `frames` (1 for still) and `durationMs` (null when unknown) for GIF, APNG, animated WebP and still WebP/PNG/JPEG.
- [ ] Malformed or truncated animation blocks fall back to frames=1 without throwing.
- [ ] Unit tests cover GIF, APNG, animated WebP, still WebP and a malformed buffer.

## Migration ownership

None. Schema lands in V2 (migration 055).

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Consumed by: V2, V3, V6
- Sibling lane: epic-entity-image-select-generate (S6 gallery badge consumer)

## Caveats

- **Partial failure**: a bad animation block must not fail asset creation; degrade to still.
- **Performance**: parse headers only; never decode all frames in the metadata pass.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
