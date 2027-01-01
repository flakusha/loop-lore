<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Deterministic replay receipt undo

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-replayability

**Summary:** Bounded (worldId,tick) journal, tick-seeded RNG, undo(receipt) via XG-05 applyWorldInput.
**Context:** XG-16 (2026-12-13 duplicate check); epic-replayability (git issue 4aa052b).
**Acceptance Criteria:** Bounded journal, deterministic RNG, receipt-based undo, replayability + BUG cross-links.

## Summary

Add a bounded `(worldId,tick)` journal, tick-seeded RNG, and `undo(receipt)` via XG-05 `applyWorldInput`. Cross-link the FEAT/TASK replayability tickets and the wall-clock BUG. This is XG-16 from the 2026-12-13 duplicate check.

## Context

Under epic-replayability (git issue 4aa052b). Reuses `applyWorldInput` from XG-05; the decision gate on journal retention and external side effects is recorded verbatim below.

## Acceptance Criteria

- [ ] Bounded `(worldId,tick)` journal with retention cap.
- [ ] Tick-seeded RNG used for replay determinism.
- [ ] `undo(receipt)` implemented via XG-05 `applyWorldInput`.
- [ ] FEAT/TASK replayability tickets and wall-clock BUG cross-linked.

## Open Questions

**Caveats:** **yes** — journal retention + external-side-effect policy. Hazards: bounded journal requires eviction policy; external side effects cannot be undone by receipt (documented ceiling); RNG is pure and tick-seeded; undo is idempotent; observable via replay/receipt tests.

