<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Temporal fact graph episodes and validity windows

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems

**Summary:** episodes/entities/facts(valid_from,valid_to) + provenance, AUX extraction, merge-traversal recall.
**Context:** XG-12 (2026-12-13 duplicate check); distinct from in-memory KG ticket.
**Acceptance Criteria:** Temporal tables, provenance via sourceMessageIds, traversal recall, KG cross-link.

## Summary

Add `episodes/entities/facts(valid_from,valid_to)` with provenance, AUX extraction via `sourceMessageIds`, and merge-traversal recall. Cross-link the KG ticket without widening it. This is XG-12 from the 2026-12-13 duplicate check; it is distinct from the in-memory KG ticket.

## Context

Under epic-memory-knowledge-systems. The decision gate (SQLite-edge graph vs graph DB, plus migration scope) is recorded verbatim below.

## Acceptance Criteria

- [ ] `episodes`, `entities`, `facts` tables with `valid_from`/`valid_to` and provenance columns, via migration.
- [ ] AUX extraction populates facts with `sourceMessageIds` provenance.
- [ ] Merge traversal participates in recall.
- [ ] KG ticket cross-linked without widening that ticket's scope.

## Open Questions

**Caveats:** **yes** — SQLite-edge graph vs graph DB + migration scope. Hazards: validity-window overlap needs deterministic resolution; extraction partial failure is idempotent; no authorization change; traversal is read-only; observable via recall results.

