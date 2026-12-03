<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Boot sweep for orphaned IVSS `scenario_fragments` rows

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-runtime-integrity-fail-safes
**Tags:** restart-recovery, ivss, boot, reliability

**Summary:** Add a boot-time sweep that marks `scenario_fragments` rows stuck in `queued` / `running` as `failed` (and their scenes as failed), mirroring the pipeline's own failure path — no IVSS boot reconciliation exists today.

**Context:** `scenario_fragments` lives in `009_ivss.ts:53-83` (status default `planned`; `FragmentStatus` in `src/db/enums-generation.ts:167-175` with `queued` / `running` in-flight plus the `invalidated` mid-state). The run pipeline (`src/generation/ivss/run-pipeline.ts:242` `startIvssFragmentRun`) has inline failure transitions only (`:561-584`: fragment to `Failed`/`Cancelled` with `error`, scene to `Failed`) — there is no shared helper and no boot call anywhere; `src/server/start.ts` recovery calls are only `reconcileInterruptedJobs` and `initHarnessTurnQueue`. A crash leaves `queued` / `running` orphans: the ComfyUI `prompt_id` exists only in the closure (`run-pipeline.ts:421`) and the in-memory job store, and the fragments table has no provider-job column, so provider completion cannot be polled — unconditional terminal fail is the only option, exactly like the emotion-avatar precedent.

**Acceptance Criteria:**

- [ ] New sweep reuses the pipeline's failure transition: extract the inline `:561-584` update into a shared helper first, then call it from both the pipeline and the sweep (no duplicated transition logic). `scenario_fragments` rows in `queued` / `running` go to `Failed` with the pipeline's existing error convention, parent `scenario_scenes` rows go to `Failed`, same `updated_at` convention.
- [ ] Wired into `src/server/start.ts` next to `reconcileInterruptedJobs`; count on the boot-recovery log line.
- [ ] `invalidated` rows are explicitly out of scope (left untouched) and the test pins that.
- [ ] Unit test on a scratch DB: seed `queued` / `running` / `completed` / `invalidated` fragments, run the sweep, assert only the first two flip and their scenes flip with them.
- [ ] `src/server/start.test.ts` stub updated if the new import would otherwise load the real module.

**Related:**

- `src/generation/ivss/run-pipeline.ts`
- `src/server/start.ts`
- `src/characters/services/emotion-avatar-service/restart-reconcile.ts`
- `TASK-emotion-avatar-job-restart-reconciliation.md`
- `TASK-ivss-video-run-pipeline.md`

git issue: f46edcb

- `epic-runtime-integrity-fail-safes.md`

**Caveats:** No provider completion check is possible (no durable prompt id) — orphans are failed unconditionally, never resumed, matching the shipped emotion-avatar behavior. No owner/instance column on `scenario_fragments`, so the sweep is instance-blind; acceptable under the single-instance SQLite topology, noted as a limit for shared-DB topologies. Scene aggregate update must mirror the pipeline exactly (no aggregate recompute exists — `assembly.ts:146` only filters `Completed`).
