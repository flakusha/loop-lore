<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox embedded recipe ingest

**Status:** Not Started
**Priority:** low
**Effort:** Medium
**Epic:** epic-avatar-alpha-vn-layering
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Follow-on from BUG-emotion-avatar-fallback-metadata-incomplete: ingest honkbox embedded recipes (generation parameters stored alongside artifacts) into the emotion-avatar fallback path so avatar regeneration reuses the exact recipe instead of reconstructing parameters from incomplete metadata. Only uncovered item from the 2026-11-24 consumer-tasks draft round. Acceptance: fallback consumes the recipe when present, degrades to current behavior when absent, never a hard failure; tests passing; docs updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
