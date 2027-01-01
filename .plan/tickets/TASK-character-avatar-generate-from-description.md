<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Character avatar generate from description

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-entity-image-select-generate
**Tags:** generation, avatars, frontend
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Select/generate lane (S). Epic: epic-entity-image-select-generate.

## Scope

Character avatar generation dialog: `openImageGenerator({ spec, bindActorAvatar, onGenerated })`
with the prompt from S3, editable options, preview, and `POST /api/v1/generation/image`
including `bindActorAvatar`. Result offers Use / Regenerate / Adjust prompt; closing aborts.

## Dependencies

S1 (picker optional for base preview), S3.

## Acceptance Criteria

- [ ] "Generate" in the avatar block opens the dialog prefilled from the character spec.
- [ ] Prompt and negative prompt are editable; size/steps/sampler/seed/model reuse `image-gen-options` where not chat-bound.
- [ ] Generate calls `POST /api/v1/generation/image` with `bindActorAvatar` and shows the returned asset.
- [ ] Use writes the returned asset id (and avatar id when present) into the existing edit state; Regenerate re-submits; closing aborts the fetch.
- [ ] Errors and in-flight states are shown (disabled button, spinner, `aria-busy`).
- [ ] Tests for prefill, success/use, abort, and error.

## Migration ownership

None.

## Cross-links

- Epic: epic-entity-image-select-generate
- Depends on: S3 (S1 optional)
- Related: S2, V9 (scope pin), `src/generation/image-gen-route.ts:124,373-376,678-683`

## Caveats

- **Partial failure**: a closed dialog must not leave a half-bound avatar (server discard-on-cancel).
- **Authorization**: the actor must be owned by the caller before generation is paid for.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
