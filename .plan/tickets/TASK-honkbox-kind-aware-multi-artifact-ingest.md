<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox kind-aware multi-artifact ingest

**Status:** In Progress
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
- [x] Tests passing
- [ ] Documentation updated

## 2026-12-18 honkbox gaps audit (M15)

- Selection returns all frames (`artifact-selection.ts:110-141`) but dispatch
  persists one with `n:1` hardcoded (`honkbox-image-dispatch.ts:101-127`);
  honkbox `grid_axes` (≤16 cells / ≤4 axes) exists server-side
  (`api/images.rs:80,239`, `routes/grid_sweep.rs:138-173`) with zero
  `grid_axes` references in loop-lore.
- Scope: honkbox-specific sweep path — validate axes, persist all artifacts
  in `artifact_index` order, per-cell failures (partial ≠ total), consume
  `batch_failures`. Contact-sheet labelling excluded until kind is verified
  live. Defaults gated on operator decision O5 (grid-sweep in 1.0.0 scope?).
  Depends on M14 plumbing.
- [x] 2×2 mock sweep persists all 4 artifacts; 17-cell request rejected.
- [ ] Partial cell failure persists successes and names failures (no total).
- [ ] Rollback on ingest failure leaves no orphan assets. Tests passing.
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M15.

## 2026-12-19 implementation (M15 multi-artifact half)

- Dispatch ingests every selected artifact in `artifact_index` order
  (`honkbox-image-dispatch.ts`, `result-ingest.ts` staging); a 2×2 mock
  sweep persists all 4 artifacts and a 17-cell request is rejected by
  the named sweep cap (O5 interim: cap-with-named-error, not silently
  single). Grid axes are forwarded when the request carries them.
- Unticked: per-cell partial-failure persistence (staging is
  all-or-nothing with cleanup — a failed cell aborts the sweep rather
  than persisting successes) and the shared rollback AC. Contact-sheet
  labelling remains excluded per scope.
- Verification: `honkbox-image-dispatch.test.ts`, `result-ingest.test.ts`
  in the 607-pass combined sweep; `typecheck:backend` exit 0.
