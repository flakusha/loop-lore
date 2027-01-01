<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Emotion avatars generate from description

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-entity-image-select-generate
**Tags:** emotions, avatars, generation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Select/generate lane (S). Epic: epic-entity-image-select-generate.

## Scope

Emotion avatars generated from the character description: base-avatar picker/generator in
the existing panel, `promptPrefix` composed from S3, seed strategy, progress reuse, and
scope forwarding once V9 lands.

## Dependencies

S3, S4, V9 (scope forwarding).

## Acceptance Criteria

- [ ] The emotion panel can pick a base avatar from the gallery or generate one.
- [ ] `promptPrefix` is composed from the character spec, not hand-typed.
- [ ] Seed strategy is exposed and passed through; existing progress/SSE UI is reused.
- [ ] When V9 is available, the request forwards world/location scope so variants land in the right set.
- [ ] Reuses the existing base-avatar ownership guard; does not reopen the Wontfix IDOR.
- [ ] Tests for prompt composition, base selection, and scope forwarding.

## Migration ownership

None.

## Cross-links

- Epic: epic-entity-image-select-generate
- Depends on: S3, S4, V9
- Related: `BUG-emotion-avatar-baseavatarid-is-unchecked-cross-user-asset-me` (Wontfix; guard already exists), `FEAT-avatar-expression-system`, `TASK-actor-emotion-avatars-frontend` (Done)

## Caveats

- **Authorization**: keep the existing `startBatchGeneration` actor/base-avatar guard; do not bypass it with a direct asset id.
- **Cost**: batch generation is paid; confirm the preview before dispatch.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
