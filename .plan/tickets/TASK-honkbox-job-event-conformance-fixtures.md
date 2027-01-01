<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox job event conformance fixtures

**Status:** In Progress
**Priority:** low
**Effort:** Small
**Epic:** epic-platform-integrations
**Tags:** honkbox
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Promoted from REVIEW-ticket-gaps-1216.md (proposed filing 6, P3).

Evidence / scope note: honkbox job/event conformance tests already landed in the same commit as the golden capability fixture tests (dev 5824f3e3 / c34e0585). This ticket is scoped to the remaining residual only: shared fixture use by the delivery ticket. Status stays Not Started for the residual; the landed conformance coverage is acknowledged, not re-filed.

Problem/Evidence:

- Golden job/event payload fixtures (submit/list/cancel + SSE envelope) now exist from the landed conformance tests.
- Residual: `TASK-honkbox-generation-result-delivery-and-asset-ingest.md` should consume the same shared fixtures instead of parallel copies.

**Context:**

Golden job/event conformance coverage (submit/list/cancel plus the SSE envelope) and the parse fixtures already landed (dev 5824f3e3 / c34e0585), so this ticket is scoped to the residual shared-fixture wiring for the delivery ticket rather than re-filing conformance tests. Remaining parallel test copies were consolidated into `src/test-utils/honkbox-job-event-fixtures.ts`; no new provider was built.

**Acceptance Criteria:**

- [x] Landed conformance tests acknowledged (dev 5824f3e3 / c34e0585); no duplicate fixtures filed.
- [x] Delivery ticket (`TASK-honkbox-generation-result-delivery-and-asset-ingest.md`) consumes the shared job/event fixtures (submit/list/cancel + SSE envelope).
- [x] Any remaining fixture gap found during that wiring is folded in here or split explicitly.

**Evidence (worktree honkbox-conformance-1216, 2026-12-16):**

Audit: golden job/event conformance already landed
(`result-ingest.fixture.test.ts`: job_result parse, events_dropped
reconcile, SSE cursor/envelope; `provider.test.ts:185` submit/list/
cancel + events routes). Residual was parallel copies: an identical
`deliveryProbe()` in 4 suites and `JOB_RESULT_FRAME`/`sseFrame` only
in the fixture test. Extracted to shared
`src/test-utils/honkbox-job-event-fixtures.ts`
(`honkboxDeliveryProbe`, `HONKBOX_JOB_RESULT_FRAME`,
`honkboxSseFrame`); rewired `result-ingest.fixture.test.ts`,
`artifact-delivery.test.ts`, `result-ingest.test.ts`,
`openscad-ingest.test.ts` to import it; parallel copies deleted.
No fixture gap remained after wiring (submit/list/cancel already
pinned in provider tests). Embeddings config-only parity and
model-metadata role hints are separate tickets
(`TASK-honkbox-openai-compat-parity-matrix.md`,
`TASK-honkbox-model-metadata-role-hints.md`), not this ticket;
no new provider built. Verification + commit SHA appended
post-commit in the lane report; not finalized.

git issue: e87b063
