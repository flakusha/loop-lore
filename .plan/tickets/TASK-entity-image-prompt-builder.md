<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Entity image prompt builder

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-entity-image-select-generate
**Tags:** generation, prompt, frontend
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Select/generate lane (S). Epic: epic-entity-image-select-generate.

## Scope

Pure `buildEntityImagePrompt(spec)` for character/world/location specs plus unit tests.
Decide the `src/generation` vs `src/utils` runtime import boundary for the frontend.

## Dependencies

None. Parallel-safe with V1 and S1.

## Acceptance Criteria

- [ ] Deterministic prompt for each kind, using name + the fields that exist (summary, personality, appearance, outfit, lore, world name, content rating).
- [ ] Negative prompt defaults and aspect presets (square/portrait/landscape) are returned.
- [ ] Missing fields are omitted cleanly (no "undefined" in the prompt).
- [ ] Snapshot/unit tests for all three kinds and a minimal spec.
- [ ] The chosen module location is importable from frontend code (typecheck proves it) or documented why not.

## Migration ownership

None.

## Cross-links

- Epic: epic-entity-image-select-generate
- Consumed by: S4, S5, S6, S7
- Related: emotion-avatar prompt convention in `src/characters/services/emotion-avatar-service/single-generation.ts:56-84`

## Caveats

- **Consistency**: reuse the existing portrait prompt wording where possible instead of inventing a second style.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
