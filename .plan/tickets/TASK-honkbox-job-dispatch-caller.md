<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox job dispatch caller

**Status:** Done
**Priority:** high
**Effort:** Medium
**Epic:** epic-platform-integrations
**Tags:** honkbox

**Scope:** Production honkbox image-job dispatch connecting the already-shipped submit, artifact and ingest helpers to loop-lore asset creation.

**Summary:**

Add one production caller that submits a bounded honkbox image job, waits through the existing SSE/snapshot reconciliation path, verifies the selected artifact, and persists it as a loop-lore asset row. The client helpers already exist but have no non-module callers; this ticket wires one dispatch site rather than adding a new job, artifact, event, or asset protocol.

**Context:**

`src/generation/providers/honkbox/provider.ts:406 runHonkboxImageJob`, `src/integrations/honkbox/artifacts.ts:112 putHonkboxArtifact` / `:248 downloadHonkboxArtifactToTempFile`, and `src/integrations/honkbox/result-ingest.ts:442 ingestHonkboxJobResult` are implemented and tested in-module, but a read-only inventory found zero non-module references across `src/`, `packages/`, `scripts/`, `plugins/`, and `tests/`. `TASK-honkbox-generation-result-delivery-and-asset-ingest` is Done for the client contracts; `TASK-honkbox-job-frame-artifact-metadata-and-jobs-replay` owns selector/reconcile semantics. The residual is the dispatch site, not another client implementation.

L1 acceptance from `../honkbox/.tmp/research/honkbox-feature-review-loop-lore-next-2026-11-28.md`: one honkbox image run lands as one loop-lore asset row; no base64 on the response path; failed or cancelled jobs create no asset row; a dropped SSE frame recovers via a jobs snapshot or fails with a named error.

**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Caveat details:**

- TOCTOU/security: verify artifact id, sha256, size, content type, and path confinement before linking; never trust a caller-provided path or remote URL.
- Authorization: use the server-held honkbox credential; never expose the key to browser code.
- Parallelism/lock lifecycle: one logical dispatch owns one job id and one idempotency key; concurrent submits must not create duplicate asset versions.
- Partial failure/rollback: a storage or verification failure must leave no success asset row; do not compensate by deleting unrelated assets.
- Stale state/data races: SSE frames are telemetry, not publication proof; reconcile against the bounded jobs snapshot and fail closed on an indeterminate result.
- Idempotency: retry with the same key and body; changed body with the same key is a conflict, not a second job.
- Observability: emit named errors for missing capability, missing artifact, mismatch, cancel, and snapshot reconciliation failure.

**Acceptance Criteria:**

- [x] One real or fixture-driven honkbox image-job dispatch produces exactly one validated, hashed, linked loop-lore asset row.
- [x] The dispatch path requires `features.jobs`, `features.events`, and `features.artifactDelivery` from a parsed capabilities document and fails closed when absent.
- [x] Use the existing submit/client helpers; no new artifact protocol, SSE reader, job registry, asset store, or base64 response path.
- [x] Failed, cancelled, or indeterminate jobs create no asset row; a mismatched sha256/size/content type produces a named error.
- [x] A dropped SSE frame is reconciled from `GET /v1/jobs` snapshot metadata or fails with a named reconciliation error; reconnect/cancel races do not report false success.
- [x] GPU admission stays single-sided: honkbox admits; loop-lore holds no scheduler slot.
- [x] Focused dispatch tests cover success, cancellation, artifact mismatch, and dropped-frame reconciliation, with no live GPU or model fixture required.

**Verification:**

- `bun test --isolate src/generation/honkbox-image-dispatch.test.ts src/generation/image-gen-route.test.ts src/routes/admin/honkbox-status.test.ts` — 44 pass, 0 fail.
- `bun run typecheck:backend` — clean.
- `bunx dprint check <changed TS>` and `bunx eslint <changed TS>` — clean after `dprint fmt` / `eslint --fix`.
- `bunx markdownlint-cli2 .plan/tickets/TASK-honkbox-job-dispatch-caller.md` — 0 issues.
- `giwt plan validate --diff-base dev` — 12/12 gates pass; only pre-existing advisories.

**Implementation notes:**

- Wired at `handleImageGeneration` only when no local sd provider is configured, so a dual setup never submits twice.
- One artifact per dispatch; the verified digest rides on the ingest outcome because `dedupe:false` stores a NULL `content_hash` by design.
- Avatar binding and chat-background extras remain on the inline local path; the honkbox branch owns only the asset row.

**Non-goals:**

No OpenSCAD or Blender job wiring, multi-artifact bundle ingest, immutable-version redesign, production MCP surface, engine import/build, or changes to honkbox. No refiling of the already-landed single-artifact selection work.

**Related:**

- `.plan/tickets/TASK-honkbox-generation-result-delivery-and-asset-ingest.md` — landed client contracts; this ticket adds the missing caller.
- `.plan/tickets/TASK-honkbox-job-frame-artifact-metadata-and-jobs-replay.md` — selector/snapshot reconcile semantics.
- `.plan/tickets/TASK-consume-honkbox-capabilities-contract.md` — capability gate source.
- `.plan/tickets/TASK-honkbox-provider-wiring-and-gpu-admission-ownership.md` — single-sided admission boundary.
- `.tmp/research/full-cycle-app-integrations-2026-11-25/plan-promotion-map.md` — P6 multi-artifact boundary.

## 2026-12-03 path-correction addendum

- The Context path `src/generation/providers/honkbox/provider.ts:406` is obsolete: `runHonkboxImageJob` lives at `src/integrations/honkbox/provider.ts:401-421` (artifact-delivery overload `:406-410`, implementation `:412-421`), with its production call site at `src/generation/honkbox-image-dispatch.ts:100`. The "zero non-module references" sentence in Context describes the pre-implementation inventory, not current state. Status remains Done.
