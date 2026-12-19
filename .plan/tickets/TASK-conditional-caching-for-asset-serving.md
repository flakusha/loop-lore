<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Conditional caching for asset serving

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** assets, serving, performance
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Conditional caching and range serving for asset responses: ETag from `content_hash`, 304,
`Content-Disposition: inline`, and Accept-Ranges for video. Keep the current private
`no-store` policy until a security review signs off on a change.

## Dependencies

V2.

## Acceptance Criteria

- [ ] `/raw` and `/thumb` return a stable ETag derived from the stored content hash.
- [ ] `If-None-Match` yields 304 with no body.
- [ ] `Content-Disposition: inline` is set for image/video responses.
- [ ] Range requests are honoured for video and rejected/ignored safely for images.
- [ ] Visibility checks still run before any cached response is served.
- [ ] Tests cover 200, 304, range, and a private asset.

## Migration ownership

None.

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V2
- Consumed by: V12
- Sibling lane: epic-entity-image-select-generate (picker thumbnails benefit)

## Caveats

- **Security**: do not weaken per-viewer authorization for cache hits.
- **Stale state**: ETag must change when the asset is replaced.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
