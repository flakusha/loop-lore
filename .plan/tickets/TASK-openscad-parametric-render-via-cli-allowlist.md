<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: OpenSCAD parametric render via CLI allowlist

**Status:** Done
**Scope:** loop-lore consumer for honkbox's typed `POST /v1/jobs/openscad` route
**Priority:** low
**Effort:** Small
**Epic:** epic-external-creative-tool-bridge (3D track: epic-3d-generation)
**Producer:** honkbox `FEAT-openscad-parametric-prop-jobs`
**Caveats:** capability changes after probe, SSE gaps, idempotency conflicts, timeout/cancel, partial publication, manifest/asset mismatch

**Summary:**

Add the loop-lore half of the honkbox OpenSCAD `openscad-prop-v1` job contract. The
consumer sends only bounded box/cylinder dimensions and an exact engine version,
then reuses the existing Honkbox event, reconciliation, artifact and asset-ingest
paths. Honkbox generates the SCAD recipe and owns the supervised CLI process;
loop-lore never receives or forwards raw SCAD, paths or argv.

**Context:**

The producer route is implemented by honkbox `FEAT-openscad-parametric-prop-jobs`
and accepts one closed request:

```json
{
  "manifest": 1,
  "prop": {
    "kind": "box",
    "width_mm": 40,
    "depth_mm": 25,
    "height_mm": 10
  },
  "engine": { "openscad_version": "2021.01" },
  "output": { "max_bytes": 1048576 },
  "timeout_secs": 120
}
```

The alternative `prop` is
`{"kind":"cylinder","diameter_mm":20,"height_mm":30,"segments":64}`.
Acceptance is `202 {job_id,status:"queued",bundle?}`. STL (`model/stl`) is the
only v1 output.

Branch state under review:

- `src/integrations/honkbox/openscad.ts` exports `OpenScadProp`,
  `OpenScadJobRequest`, `OpenScadJobAccepted`, `OpenScadJobCompletion`,
  `submitHonkboxOpenScadJob` and a consumer-safe validator driven by the
  advertised `openscad_limits`.
- `src/integrations/honkbox/openscad-ingest.ts` wraps the existing job-result
  ingest with strict completion-manifest verification. It does not add another
  event reader, artifact protocol or job ledger.
- Existing `HonkboxDispatchOptions`, named Honkbox errors and `safeFetch`
  conventions remain the transport boundary.

Admission is fail-closed. A usable, supported capabilities probe must advertise
`features.jobs === true`, `features.openscad === true`, and an available
`externalTools.tools` entry with id `openscad` and capability
`parametric_mesh`. Missing, stale-degraded, malformed or unavailable evidence
produces a named unavailable error before submit I/O.

`openscad_limits` supplies `max_output_bytes`, `default_timeout_secs`,
`max_timeout_secs`, `min_dimension_mm`, `max_dimension_mm`, `min_segments` and
`max_segments`. Validation rejects unknown fields, non-finite or out-of-range
dimensions, invalid segment counts, oversize output, excessive timeouts and
unsupported manifest versions.
`engine.openscad_version` must exactly match the available OpenSCAD tool version. A
request may omit `timeout_secs` to use the advertised default. The client never
substitutes a larger local limit when the producer omits or publishes invalid
limits.

Submission uses `Idempotency-Key` when supplied; the header must contain
1..=128 characters. Retries of one logical submission must resend the same key
and identical body. A changed body with the same key is a producer conflict,
not permission to create another job. The key does not replace durable
loop-lore retry/run identity.

Lifecycle handling reuses `openHonkboxEventStream`, `parseHonkboxJobEvent`,
`selectHonkboxArtifact` and `ingestHonkboxJobResult`. `events_dropped` or a
missing result reconciles through `GET /v1/jobs`; a missed frame is never
reported as success. The OpenSCAD wrapper requires the accepted `bundle` ULID
and mints a short-lived signed content URL for `manifest.json` through
`POST /v1/content-urls` (the request field `job_id` carries the bundle id), fetches it
`openscad-prop-v1` recipe version, engine/prop request echo, positive artifact
bytes and triangle count, componentwise ordered geometry bounds, and the single
`output.stl` artifact's id, sha256 and byte size against the ingested model
asset. The signature covers the content URL; the JSON manifest is not claimed
to carry its own signature field.

Ownership follows `SOL-blender-job-boundary-and-contract`: loop-lore owns typed
intent, authorization, approval, branch/source identity, `DevelopmentRun`,
immutable asset versions, save grants, capability selection, UI and retry
policy. Honkbox owns discovery/version probes, the closed recipe, admission,
process supervision, timeout/cancel, logs, staged artifacts, manifest-last
publication and artifact identity. The resulting STL remains a `model` asset;
`TASK-asset-versioning` governs immutable-version/provenance behavior, and
`TASK-mesh-qa-and-repair-chain` is the downstream consumer rather than work
performed by this submit client.

**Related Work:**

- `epic-external-creative-tool-bridge` — production CLI/API boundary and no
  generic raw-command bridge.
- `epic-3d-generation` — model asset and post-processing track.
- `TASK-mesh-qa-and-repair-chain` — downstream QA/repair consumer.
- `TASK-asset-versioning` — immutable content/version identity and provenance.
- `SOL-blender-job-boundary-and-contract` — shared producer/consumer DCC
  ownership boundary.

**Non-Goals:**

- No MCP transport, MCP Tasks ledger, GUI control or local OpenSCAD subprocess.
- No engine import/build or export packaging; that remains with
  `epic-game-asset-pipeline-export`.
- No raw SCAD/Python, caller paths, argv, shell strings, include/library or
  plug-in passthrough.
- No printer actuation, native CAD round-trip, mesh repair, automatic tool
  installation, silent backend failover or second run/artifact protocol.

**Acceptance Criteria:**

- [x] Capability and external-tool gates fail closed unless the supported probe
      proves jobs, OpenSCAD, `parametric_mesh` and valid advertised limits.
- [x] The public module exports the typed request/accepted/completion DTOs,
      submit helper and advertised-limit validator.
- [x] Box/cylinder requests validate finite bounded values, exact engine pin,
      manifest version, output cap and optional timeout before any submit I/O.
- [x] Submit targets `POST /v1/jobs/openscad`, parses the queued acceptance and
      applies optional 1..=128-character `Idempotency-Key` semantics.
- [x] Completion reuses existing SSE parsing, artifact selection, jobs-snapshot
      reconciliation and remote model-asset ingest.
- [x] The path-free completion is fetched through a valid same-origin signed
      content URL and verified by schema, recipe/version/prop echo and artifact
      id/hash/size before it is returned with the ingested `model/stl` asset.
- [x] Missing/malformed manifests, request-echo mismatches and artifact
      mismatches fail with named errors; failed/cancelled/no-result jobs create
      no success result.
- [x] Documentation states the producer/consumer boundary and preserves the
      no-MCP, no-engine-export and no-raw-SCAD/path/argv non-goals.

## Verification

- `bun test --isolate` over `capabilities.test.ts`, `openscad.test.ts` and
  `openscad-ingest.test.ts`: 72 passed, 0 failed.
- `bunx tsc --noEmit`: no errors.
- dprint, ESLint and markdownlint: clean for every touched file.
- Contract-review follow-up: producer and consumer now share advertised minimum
  and maximum dimension/segment bounds. Missing minima fail closed, and manifest
  fetch options no longer require the unrelated artifact-download `maxBytes`.

- Adversarial-review follow-up: HTTP 409 is a typed
  `HonkboxOpenScadConflictError` carrying the producer reason; other refusal
  reasons are preserved. The requested `output.max_bytes` now caps the actual
  download, and the persisted asset must be `model/stl` before success.
- Residual: the generic asset path persists before completion-manifest
  verification. A mismatched manifest throws without returning success but can
  leave an unlinked asset row; this contract ticket does not add compensating
  deletion. No production call site is added here.

**Resolved:** 2026-11-29 registry-driven close: git issue 57326b4 (registry tip: 689465f66 Konstantin Fedotov Close issue)

## 2026-12-18 honkbox gaps audit (M20, decision-gated)

- X6: this ticket is Done for the client+ingest contract, but the exports
  have zero production callers (tests only) — Done ≠ wired.
- Operator decision O4 decides: wire one production route mirroring the
  blender-gen-route shape reusing `openscad-ingest.ts` verbatim, or delete
  both exports. Honkbox producer liveness is unverified and must be checked
  in the implementing lane. Reopen/rescope this ticket once O4 is decided;
  delete path is fileable now, wire path only after O4.
- [x] (Gated on O4) One production dispatch site, or zero references remain — `POST /api/v1/generation/openscad` landed on dev as `3b038f59c` (`feat(generation): add OpenSCAD prop generation route`), mounted in `src/generation/controller.ts` and reusing `openscad-ingest.ts`; full `bun run check` skipped by force-finalize (29-test route suite + narrow gates green in `FIXED-next-1231g.md`).
- Source: `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md` M20.
