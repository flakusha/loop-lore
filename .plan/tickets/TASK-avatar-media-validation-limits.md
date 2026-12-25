<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Avatar media validation limits

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, validation, security
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Per-avatar media limits enforced on avatar create/link routes: maximum bytes, dimensions,
frame count and duration. Reuse the global asset cap where possible and reject with a
field-specific 4xx.

## Dependencies

V2.

## Acceptance Criteria

- [ ] Limits are named constants (bytes, width/height, frames, duration) with documented defaults.
- [ ] Avatar create/link rejects an over-limit asset with a 4xx naming the exceeded limit.
- [ ] Still images are unaffected; limits apply only when the asset is animated.
- [ ] Tests: each limit at boundary and over; non-avatar assets are untouched.
- [ ] Operator-facing error text is actionable.

## Migration ownership

None.

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V2
- Related: V9 (route validation), V12 (video limits)

## Caveats

- **Security**: validate on the server, never trust the declared MIME type.
- **TOCTOU**: check the stored asset record, not the upload request.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
