<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox job artifact pipeline dispatch or delete

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

ingestHonkboxJobResult, runHonkboxImageJob, openHonkboxEventStream, cancelHonkboxJob, getHonkboxJobs, putHonkboxArtifact have zero production callers outside src/integrations/honkbox and tests. The ingest path itself is complete (result-ingest.ts SSE frames to artifact selection to ranged download to asset persistence). Either wire one dispatch site calling ingestHonkboxJobResult, or delete the six dead exports. Acceptance: one production dispatch site, or six exports removed with no remaining references; tests passing; docs updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
