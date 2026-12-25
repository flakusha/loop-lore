<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Agent editable core memory blocks

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems

**Summary:** Bounded per-scope block table with pinned vs agent-writable flag, injection via src/memory/injection/, audit.
**Context:** XG-29 (2026-12-13 duplicate check); gate: may agents mutate pinned context.
**Acceptance Criteria:** Block table, injection, AUX/cron consolidation, authorization + audit.

## Summary

Add a bounded per-scope block table with pinned vs agent-writable flags, injection via `src/memory/injection/`, AUX/cron consolidation, and authorization plus audit for edits. This is XG-29 from the 2026-12-13 duplicate check.

## Context

Under epic-memory-knowledge-systems. Decision gate: may agents mutate pinned context; if no, amend `TASK-char-memory-consolidation.md` instead. Recorded verbatim below.

## Acceptance Criteria

- [ ] Bounded per-scope block table with pinned vs agent-writable flag.
- [ ] Injection via `src/memory/injection/`.
- [ ] AUX/cron consolidation reuses the shipped path.
- [ ] Authorization plus audit for agent edits.

## Cross-links

- if agents may not mutate pinned context, amend `TASK-char-memory-consolidation.md` instead

## Open Questions

**Caveats:** **yes** — may agents mutate pinned context? if no, amend `TASK-char-memory-consolidation.md` instead. Hazards: pinned-block mutation is an authorization boundary (default deny); audit trail is append-only; bounded writes are idempotent; observable via injection and audit tests.

