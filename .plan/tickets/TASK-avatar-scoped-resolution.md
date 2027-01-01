<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Avatar scoped resolution

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-avatar-media-and-scoped-variants
**Tags:** avatar, selection, worlds
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

## Lane

Variant/animated lane (V). Epic: epic-avatar-media-and-scoped-variants.

## Scope

Refactor `selectAvatar` into a per-variant-set helper and add scope precedence with
fallback. Exact order: explicit pin -> world+location+persona -> world+location -> world ->
global -> base portrait. Inside each set keep the existing outfit ladder, weighted score and
fallback chain.

## Dependencies

V7.

## Acceptance Criteria

- [ ] The resolver iterates scope sets in the documented order and stops at the first non-empty set.
- [ ] Each set runs the existing outfit ladder -> weighted score -> fallback chain -> miss logic unchanged.
- [ ] Global (all-NULL) rows reproduce today's behaviour exactly.
- [ ] Base portrait remains the final server rung; client emotion fallback is untouched.
- [ ] Unit tests cover every rung, an outfit-ladder miss, and an empty set falling through.

## Migration ownership

None (reads V7 columns).

## Cross-links

- Epic: epic-avatar-media-and-scoped-variants
- Depends on: V7
- Consumed by: V9, V11, S7
- Related: TASK-character-multi-avatar (design parent, Done)

## Caveats

- **Behaviour change**: scoped rows must never leak into an unrelated world.
- **Performance**: resolve in a bounded number of queries, not one per scope rung.


**Context:**

Filed from the reconciled avatar integration plan
(`.tmp/intercom/PLAN-avatar-integration-INDEX-2026-12-19.md`); scope, dependencies and
migration ownership are in the sections above.

**Acceptance Criteria:**

The checklist in `## Acceptance Criteria` above is the source of truth for this slice.
