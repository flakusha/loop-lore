<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Memory synthesis reflection observations to inferences

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems

**Summary:** synthesizeReflections(observations) in nightly BDI cycle, new memoryType, reuse rerank.ts.
**Context:** XG-08 (2026-12-13 duplicate check); ownership confidence medium.
**Acceptance Criteria:** New synthesis seam, opt-in per world, two Done adjacent tickets cross-linked.

## Summary

Add `synthesizeReflections(observations)` to the nightly BDI cycle, writing a new `memoryType`. Reuse `rerank.ts` and make the feature opt-in per world. Cross-link the two Done adjacent tickets. This is XG-08 from the 2026-12-13 duplicate check; ownership confidence is medium (epic-memory-knowledge-systems vs epic-actor-autonomy-story-drive).

## Context

Under epic-memory-knowledge-systems. Two adjacent tickets are already Done; this slice is the reflection/observation-to-inference seam only.

## Acceptance Criteria

- [ ] `synthesizeReflections(observations)` added to the nightly BDI cycle.
- [ ] Results written under a new `memoryType`.
- [ ] `rerank.ts` reused rather than a second ranking implementation.
- [ ] Opt-in per world; default behaviour unchanged.
- [ ] Two Done adjacent tickets cross-linked.

## Open Questions

**Caveats:** none (medium confidence on ownership; no blocking decision gate). Hazards: nightly-cycle partial failure must be idempotent; no authorization boundary change; rerank is pure; observable via generated reflection rows.

