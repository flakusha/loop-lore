<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox kind-aware multi-artifact ingest

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

selectHonkboxArtifact (result-ingest.ts) ranks artifact_primary, then lowest artifact_index, then first, and never uses artifact_kind (parsed but unused in selection). Honkbox marks only primary i==0, so n>1 generations ingest image 1 and silently drop the rest. No multi-asset ingest path exists. Scope: filter selection by artifact_kind, and ingest all n artifacts as assets instead of one. Acceptance: selection prefers matching kind over bare primary; n>1 generations persist all artifacts; tests passing; docs updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated
