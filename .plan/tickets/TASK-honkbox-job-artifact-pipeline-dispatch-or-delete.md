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

## 2026-12-03 verification addendum (rescope)

- Stale premise in the Summary: all six exports have zero production callers. The landed dispatch site at `src/generation/honkbox-image-dispatch.ts:100,117,118` calls `runHonkboxImageJob`, `openHonkboxEventStream` and `ingestHonkboxJobResult` (`TASK-honkbox-job-dispatch-caller` is Done).
- Remaining dead exports: `getHonkboxJobs` (`src/integrations/honkbox/provider.ts:458`, re-exported at `src/integrations/honkbox/index.ts:92`), `cancelHonkboxJob` (`src/integrations/honkbox/provider.ts:486`, `:91`) and `putHonkboxArtifact` (`src/integrations/honkbox/artifacts.ts:112`, `:15`); references are test-only in `src/integrations/honkbox/provider.test.ts:9-10,190-191`, `provider-auth-errors.test.ts:8-9,121-166` and `artifact-delivery.test.ts:22,287-357`.
- Rescoped scope: wire or delete only the two dead job-control exports. `putHonkboxArtifact` is explicitly excluded: `BUG-honkbox-upload-drops-artifact-mime-metadata.md:14,20,30` reserves it as the first upload caller. Corrected acceptance: no dangling references after removal (or one production caller per export), focused tests passing, docs updated.
- Status stays Not Started: the dispatch half is already landed; no deletion or production caller for the two remaining exports has landed.
