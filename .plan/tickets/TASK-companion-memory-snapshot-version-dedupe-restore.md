<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Companion memory snapshot version dedupe restore

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems

**Summary:** Versioned snapshot keyed (actorId,userId), dedupe in place, inject at connect via src/chat/service/.
**Context:** XG-15 (2026-12-13 duplicate check); NPC-memory and world-version snapshots orthogonal.
**Acceptance Criteria:** Versioned table, in-place dedupe, connect-time injection, orthogonal cross-links.

## Summary

Add a versioned companion-memory snapshot keyed by `(actorId,userId)`, dedupe in place, and inject at connect via `src/chat/service/`. Cross-link the NPC-memory and world-version snapshot tickets as orthogonal slices. This is XG-15 from the 2026-12-13 duplicate check.

## Context

Under epic-memory-knowledge-systems. NPC-memory and world-version snapshot work is orthogonal; link, do not fold.

## Acceptance Criteria

- [ ] Versioned snapshot table keyed by `(actorId,userId)`.
- [ ] In-place dedupe of snapshots.
- [ ] Injection at connect through `src/chat/service/`.
- [ ] NPC-memory and world-version snapshot tickets cross-linked as orthogonal.

## Open Questions

**Caveats:** none — no decision gate recorded (XG-15 gate = none). Hazards: dedupe is a write path needing idempotency; injection is read-only at connect; no lock lifecycle change; observable via injected snapshot version.

