<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox job artifact pipeline dispatch or delete

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-platform-integrations
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

ingestHonkboxJobResult, runHonkboxImageJob, openHonkboxEventStream, cancelHonkboxJob, getHonkboxJobs, putHonkboxArtifact have zero production callers outside src/integrations/honkbox and tests. The ingest path itself is complete (result-ingest.ts SSE frames to artifact selection to ranged download to asset persistence). Either wire one dispatch site calling ingestHonkboxJobResult, or delete the six dead exports. Acceptance: one production dispatch site, or six exports removed with no remaining references; tests passing; docs updated.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [x] Implementation complete
- [x] Tests passing
- [ ] Documentation updated

## 2026-12-03 verification addendum (rescope)

- Stale premise in the Summary: all six exports have zero production callers. The landed dispatch site at `src/generation/honkbox-image-dispatch.ts:100,117,118` calls `runHonkboxImageJob`, `openHonkboxEventStream` and `ingestHonkboxJobResult` (`TASK-honkbox-job-dispatch-caller` is Done).
- Remaining dead exports: `getHonkboxJobs` (`src/integrations/honkbox/provider.ts:458`, re-exported at `src/integrations/honkbox/index.ts:92`), `cancelHonkboxJob` (`src/integrations/honkbox/provider.ts:486`, `:91`) and `putHonkboxArtifact` (`src/integrations/honkbox/artifacts.ts:112`, `:15`); references are test-only in `src/integrations/honkbox/provider.test.ts:9-10,190-191`, `provider-auth-errors.test.ts:8-9,121-166` and `artifact-delivery.test.ts:22,287-357`.
- Rescoped scope: wire or delete only the two dead job-control exports. `putHonkboxArtifact` is explicitly excluded: `BUG-honkbox-upload-drops-artifact-mime-metadata.md:14,20,30` reserves it as the first upload caller. Corrected acceptance: no dangling references after removal (or one production caller per export), focused tests passing, docs updated.
- Status stays Not Started: the dispatch half is already landed; no deletion or production caller for the two remaining exports has landed.

## 2026-12-18 honkbox gaps audit (M09, loop-lore half)

- `cancelHonkboxJob` exists test-only (`provider.ts:488`); image cancel
  discards the local asset only (`image-gen-route.ts:249-252`).
- Scope now: wire cancel into the image-dispatch cancel path (works today
  for image jobs). Delete-or-wire `getHonkboxJobs`: wire only if the M21
  snapshot reconcile needs it, otherwise delete. The honkbox-side
  cooperative sync-cancel is proposed ticket H5 (independent halves). Chat
  AbortSignal-to-cancel needs `X-Job-Id` surfacing from the shared adapter —
  scope inside the honkbox ticket, not here.
- [ ] Cancel test asserts the honkbox job is cancelled and no asset persists.
- [x] `getHonkboxJobs` has one production caller or zero references.
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M09.

## 2026-12-19 implementation (M09 loop-lore half)

- Image dispatch wires the cooperative cancel: `dispatchHonkboxImageJob`
  aborts the local SSE wait and best-effort POSTs
  `cancelHonkboxJob` (`honkbox-image-dispatch.ts`, `provider.ts`); the
  pre-aborted-signal test asserts exactly one cancel POST.
- `getHonkboxJobs` deleted (zero references in `src/`).
- Unticked: the "no asset persists" half of the cancel AC (the test
  asserts the cancel POST; asset discard on cancel stays the route-side
  `discardOnCancel` path) and the documentation clause.
- Verification: `honkbox-image-dispatch.test.ts` in the 607-pass combined
  sweep; `typecheck:backend` exit 0.
