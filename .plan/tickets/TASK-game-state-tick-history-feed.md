<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Game state tick history feed

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-2d-sprite-world

**Summary:** Bounded per-world tick history in game-state service, WS replay window/TTL, canvas consumes history + live deltas.
**Context:** XG-24 (2026-12-13 duplicate check); gate: protocol shape + tick rate.
**Acceptance Criteria:** Bounded history, WS replay TTL, canvas consumption, no netcode copy.

## Summary

Add bounded per-world tick history in the game-state service, a WS replay window/TTL, and a canvas that consumes history plus live deltas. No shooter-netcode copy. This is XG-24 from the 2026-12-13 duplicate check.

## Context

Under epic-2d-sprite-world. Decision gate on protocol shape and tick rate recorded verbatim below.

## Acceptance Criteria

- [ ] Bounded per-world tick history added to the game-state service.
- [ ] WS replay window with TTL.
- [ ] Canvas consumes history and live deltas.
- [ ] No shooter-netcode implementation copied.

## Cross-links

- none (no shooter-netcode copy)

## Open Questions

**Caveats:** **yes** — protocol shape + tick rate. Hazards: bounded history needs eviction policy; WS replay window is TTL-bounded; no authorization change; history is read-only; observable via canvas replay tests.

