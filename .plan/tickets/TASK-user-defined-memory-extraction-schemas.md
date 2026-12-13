<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: User defined memory extraction schemas

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems

**Summary:** Optional JSON Schema in src/memory/extraction.ts, reuse AUX call + validator, validate LLM output, no new dep.
**Context:** XG-31 (2026-12-13 duplicate check); lowest priority.
**Acceptance Criteria:** Schema, reused AUX/validator, output validation, no new dependency.

## Summary

Add an optional JSON Schema in `src/memory/extraction.ts`, reuse the AUX call and validator, validate LLM output, and introduce no new dependency. This is XG-31 from the 2026-12-13 duplicate check (lowest priority).

## Context

Under epic-memory-knowledge-systems. No decision gate recorded.

## Acceptance Criteria

- [ ] Optional JSON Schema added in `src/memory/extraction.ts`.
- [ ] Existing AUX call and validator reused.
- [ ] LLM extraction output validated against the schema.
- [ ] No new dependency introduced.

## Cross-links

- none

## Open Questions

**Caveats:** none (lowest priority, no decision gate). Hazards: schema validation is at the LLM-output trust boundary; default optional preserves behaviour; pure validation is idempotent; observable via extraction tests.

