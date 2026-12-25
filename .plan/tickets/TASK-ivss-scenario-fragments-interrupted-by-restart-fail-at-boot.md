<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: IVSS scenario fragments interrupted by restart fail at boot

**Status:** In Progress
**Status Note (2026-11-27):** Implemented on branch `restart-recovery` — `e8f1f8863` (sweeps); worktree-only, not landed; targeted suites and the narrow gates (md lint, changelog, size strict, coverage gaps) green.
**Priority:** medium
**Effort:** Small
**Epic:** epic-restart-recovery
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** `reconcileInterruptedFragments` in `src/generation/ivss/restart-reconcile.ts` fails fragments left `queued`/`running` by a restart and fails their scenes, mirroring the run pipeline's failure transition.

**Context:** `scenario_fragments` rows in `queued`/`running` survive a crash with no owner; the run pipeline's CAS claim predicate never matches them again. The sweep mirrors `startIvssFragmentRun`'s failure path in one transaction and leaves swept fragments runnable (`planned`/`failed`). No provider job id is stored, so provider validation is out of scope here (ticket TASK-validate-interrupted-work-against-provider-completion-before.md). Registered in the boot registry (ticket TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md).

**Acceptance Criteria:**

- [x] `queued`/`running` fragments move to `failed` with `error = restart_interrupted` and their scenes to `SceneStatus.Failed`, in one transaction
- [x] other rows untouched; idempotent
- [x] swept fragments satisfy the run pipeline's claim predicate (`planned`/`failed`) and are runnable again
- [x] storage failures propagate
- [x] registered in the boot registry

**Related:** `TASK-ivss-video-run-pipeline.md`, `epic-image-video-scenario-studio.md`, `TASK-boot-restart-recovery-registry-sweeps-durable-in-flight-stor.md`, `TASK-validate-interrupted-work-against-provider-completion-before.md`
