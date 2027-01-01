<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Persist asset frame count

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, assets, db
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Migration 055: add `assets.frame_count` (integer, default 1, not null), set it from the
detected frame count in `createAsset`, and expose `frames`/`animated` in the asset read and
gallery view-models.

## Dependencies

V1 (frame detection).

## Acceptance Criteria

- [ ] Migration 055 adds `assets.frame_count` with a default of 1; existing rows backfill to 1.
- [ ] `createAsset` persists the detected frame count; failures degrade to 1.
- [ ] Asset read/view-model exposes the frame count (or an `animated` boolean derived from it).
- [ ] Generated schema artifacts regenerated (`db:sync-types`, `db:sync-manifest`).
- [ ] Tests: still asset -> 1, animated asset -> detected count, legacy row -> 1.

## Migration ownership

V lane owns migration **055** (shared with V7; one file, both column groups).

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V1
- Consumed by: V3, V4, V5, V6, V12, S6
- Sibling lane: epic-entity-image-select-generate

## Caveats

- **Stale state**: old rows must resolve as still, not null.
- **Rollback**: the column is additive and nullable-safe; no data rewrite.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
