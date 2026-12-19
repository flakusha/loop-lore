<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Video avatar support

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, video, media
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Phase 3: short video avatars (mp4/webm) with an ffprobe-derived poster, a `<video>` slot
policy, range serving and duration/size limits. Gated behind the same animation feature
flag and reduced-motion policy.

## Dependencies

V5; TASK-MEDIA-FFPROBE-METADATA-EXTRACTION.

## Acceptance Criteria

- [ ] Video assets get a poster frame and duration facts; no poster => not eligible as an avatar.
- [ ] The render helper emits `<video muted loop playsinline poster=...>` only in allowed slots and never under reduced motion.
- [ ] Range serving works through V5; the avatar limits from V4 cover duration.
- [ ] Feature flag defaults off; stills are unaffected.
- [ ] Tests: eligible video, missing poster, reduced motion, range request.

## Migration ownership

None beyond V2's frame count (duration facts come from ffprobe metadata).

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V5, TASK-MEDIA-FFPROBE-METADATA-EXTRACTION
- Related: V3, V4, S6

## Caveats

- **Accessibility**: no autoplay with sound; no motion under reduced-motion.
- **Security**: validate the container and re-encode/scan per existing asset policy.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
