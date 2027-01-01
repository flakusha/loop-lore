<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Epic: Avatar Media & Scoped Variants

**Overview:** (see sections below)

**Status:** Not Started
**Status Note:** Not Started
**Priority:** Medium
**Effort:** Large
**Type:** Feature Epic
**Tags:** avatar, assets, animation, media, variants, worlds, locations
**Parent Epic:** Character Core System (`epic-character-core-system.md`)

## Overview

Two tightly related avatar capabilities that share the same assets/render seam:

1. **Animated media** for avatars, character/world/location pictures and gallery assets
   (GIF, APNG, animated WebP; short video last). Detection, persistence, limits,
   poster/static fallback, serving and accessible rendering.
2. **Scoped avatar variants** with fallback: a character may carry different avatars per
   world, location and persona, falling back to its default portrait when no variant matches.

Planning source:
`.tmp/intercom/PLAN-avatar-variants-animated-2026-12-19.md` and the cross-lane
reconciliation `.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`.

## Sub-Epic of

Part of **Character Core System**. Cross-links: `epic-frontend-gallery.md`,
`epic-wardrobe-avatar-variants.md`, `epic-vector-graphics-generation.md`.

## Scope

- Animated image detection (`frames`, duration) in asset metadata; `assets.frame_count`.
- Avatar/media render policy: still poster by default, animated swap only when allowed and
  motion is not reduced.
- Per-avatar media limits (size, dimensions, frames, duration).
- Conditional caching/ETag/range serving for animated and video assets.
- Gallery animation badge and poster policy.
- `character_avatars` scope columns (`world_id`, `location_id`, `persona_id`) and scope-aware
  resolution precedence with fallback to the base portrait.
- Avatar API/schema extensions, variant manager UI, message-path world/location wiring.
- Video avatars (Phase 3, after ffprobe metadata extraction).

## Key Integrations

- Assets: `packages/assets/` metadata, validation, thumbnails, serving.
- Avatar selection: `src/characters/services/avatar-service/` (`selection.ts`, `config.ts`,
  `world-config.ts`).
- Worlds/locations: `world_avatar_config` overrides and world-scoped context on the message
  path.
- Generation/emotion variants: `epic-emotion-avatar-message-binding.md`,
  `FEAT-avatar-expression-system.md`, `TASK-character-multi-avatar.md` (Done design parent).
- Sibling lane `epic-entity-image-select-generate.md` owns the shared picker/generator.

## Tasks

Filed as tickets V1-V12; see the ticket index.

## Dependencies

- Parent: `epic-character-core-system.md`.
- Sibling: `epic-entity-image-select-generate.md` (select/generate lane).
- Sibling: `epic-wardrobe-avatar-variants.md` (outfit/emotion selection ladder).
- Existing: `TASK-avatars-dynamic-2d.md` (rigged Spine animation, separate concern),
  `TASK-vector-gen-animated-raster.md` (producing animated rasters, separate concern),
  `TASK-MEDIA-FFPROBE-METADATA-EXTRACTION` (video facts).

## Linked Tasks

- TASK-detect-animated-image-frames
- TASK-persist-asset-frame-count
- TASK-animated-avatar-render-policy
- TASK-avatar-media-validation-limits
- TASK-conditional-caching-for-asset-serving
- TASK-gallery-animation-badge-and-poster
- TASK-avatar-world-scope-schema
- TASK-avatar-scoped-resolution
- TASK-avatar-scope-routes-and-validation
- TASK-variant-manager-world-scope-ui
- TASK-message-avatar-world-context-wiring
- TASK-video-avatar-support