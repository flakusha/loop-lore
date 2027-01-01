<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Story bible drafting scaffold

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-world-management-ui

**Summary:** story_bible table via migration, budgeted injection of enabled fields, reuse worlds/prompts.
**Context:** XG-19 (2026-12-13 duplicate check); doc-type vs world-lore gate recorded in caveats.
**Acceptance Criteria:** Migration, field gating + budget tests, no second lorebook.

## Summary

Add a `story_bible` table via migration, budgeted injection of enabled fields, and reuse worlds/prompts with no second lorebook. Tests for field gating and budget. This is XG-19 from the 2026-12-13 duplicate check.

## Context

Under epic-world-management-ui. The decision gate (world-lore vs new doc type, plus which consuming prompt sections) is recorded verbatim below.

## Acceptance Criteria

- [ ] `story_bible` table added via migration with generated schema artifacts.
- [ ] Budgeted injection of enabled fields.
- [ ] Worlds/prompts reused; no second lorebook.
- [ ] Tests for field gating and budget enforcement.

## Open Questions

**Caveats:** **yes** — world-lore vs new doc type + consuming prompt sections. Hazards: budget is a request-boundary guard; injection is read-only; no lock lifecycle; idempotent field gating; observable via gating/budget tests.

