<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Honkbox OpenSCAD typed jobs

Loop-lore can ask a configured Honkbox instance to render a bounded parametric
box or cylinder through an operator-provisioned OpenSCAD executable. Honkbox
generates the SCAD recipe and runs the CLI; loop-lore sends typed dimensions,
follows the existing job lifecycle, verifies the completion manifest and stores
the resulting STL as a model asset.

This guide describes the consumer contract. Task status and implementation
scope remain authoritative in
[`TASK-openscad-parametric-render-via-cli-allowlist`](/.plan/tickets/TASK-openscad-parametric-render-via-cli-allowlist.md).

## Prerequisites

The configured Honkbox endpoint must return a usable, supported v1
capabilities document with all of the following:

- `features.jobs: true`;
- `features.openscad: true`;
- an available `externalTools.tools[]` entry whose `id` is `openscad` and whose
  `capabilities` include `parametric_mesh`;
- valid `openscad_limits` containing `max_output_bytes`,
  `default_timeout_secs`, `max_timeout_secs`, `min_dimension_mm`,
  `max_dimension_mm`, `min_segments` and `max_segments`.

The consumer fails closed before submit I/O when any evidence is missing,
malformed, unavailable or belongs to an unsupported contract. Honkbox advertises
`openscad` only after its bounded engine probe succeeds. Operators provision
and update OpenSCAD; loop-lore does not install it.

## Submit a typed prop

The loop-lore HTTP entry point is `POST /api/v1/generation/openscad` (synchronous, chat-linked `model/stl` asset on success, 501 when the capability is off); the Honkbox producer route is `POST /v1/jobs/openscad`. The loop-lore integration
exports `submitHonkboxOpenScadJob`, `validateHonkboxOpenScadRequest`,
`fetchHonkboxOpenScadManifest`, `ingestHonkboxOpenScadJobResult` and
`HonkboxOpenScadManifestError`, plus these TypeScript DTOs:

- `OpenScadProp`;
- `OpenScadJobRequest`;
- `OpenScadJobAccepted`;
- `OpenScadCompletionArtifact`;
- `OpenScadJobCompletion`.

A box request has this wire shape:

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

A cylinder replaces `prop` with:

```json
{
  "kind": "cylinder",
  "diameter_mm": 20,
  "height_mm": 30,
  "segments": 64
}
```

Dimensions are millimetres. `timeout_secs` is optional; omitting it uses the
advertised producer default. STL is the only v1 output.

The consumer validator uses the advertised limits rather than duplicating
producer bounds:

| Request field | Validation |
| --- | --- |
| `manifest` | Exactly `1` |
| box dimensions | Finite numbers in `min_dimension_mm..=max_dimension_mm` |
| cylinder diameter/height | Finite numbers in `min_dimension_mm..=max_dimension_mm` |
| `segments` | Integer in `min_segments..=max_segments` |
| `engine.openscad_version` | Must exactly match the available OpenSCAD tool version |
| `output.max_bytes` | Positive integer no greater than `max_output_bytes` |
| `timeout_secs` | Positive integer no greater than `max_timeout_secs` |

Unknown fields and raw SCAD/Python, filesystem paths, argv, shell strings,
include/library paths and plug-ins are rejected. A producer that omits or
publishes invalid limits is unsupported, not a reason to fall back to local
maxima.

A successful submit returns HTTP 202:

```json
{
  "job_id": "job_01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "status": "queued",
  "bundle": "01ARZ3NDEKTSV4RRFFQ69G5FAV"
}
```

The producer returns `bundle` for admitted OpenSCAD jobs. The DTO keeps it
optional for shared acceptance parsing, but manifest ingest requires it and
fails before I/O when it is absent. Acceptance is not completion and does not
imply that an asset exists yet.

## Retry safely

`submitHonkboxOpenScadJob` accepts submit options including an optional
`Idempotency-Key`. When present, the header must contain 1..=128 characters.

- Reuse the same key and identical request body when retrying one logical
  submission.
- Use a fresh key for different work.
- Treat reuse with a changed body as a conflict; do not silently create another
  job.

The header supplements, rather than replaces, loop-lore's durable run and retry
identity.

## Follow completion

The OpenSCAD integration reuses the existing Honkbox lifecycle path:

1. Open `GET /v1/events` with `openHonkboxEventStream`.
2. Parse frames with `parseHonkboxJobEvent` and select the job result with
   `selectHonkboxArtifact`.
3. On `events_dropped` or a missing result, reconcile against `GET /v1/jobs`.
   A missed frame is never treated as success.
4. Download and ingest the selected artifact through
   `ingestHonkboxJobResult`; `model/stl` lands as a loop-lore `model` asset.
5. Use `ingestHonkboxOpenScadJobResult` to pair that asset with its verified
   `OpenScadJobCompletion`.

Cancelled, failed and no-result outcomes return structured non-success results.
Transport, capability, artifact-integrity and manifest errors remain named
errors rather than successful empty assets.

## Verify the completion manifest

The manifest JSON is not itself claimed to be signed. Instead, the consumer:

1. Requires the accepted `bundle` ULID, then requests a short-lived signed
   content URL from `POST /v1/content-urls` with that bundle id in the request
   field named `job_id`. The live registry `job_id` remains the SSE/cancel
   identity and is not a bundle read id.
2. Accepts only a same-origin, read-scoped, unexpired URL for that exact bundle
   and content name. Redirects, credentials, alternate paths and unsigned
   bearer fallback are rejected.
3. Parses the bounded response with an exact schema: no unknown fields, manifest
   version `1`, recipe version `openscad-prop-v1`, canonical prop, engine
   version, recipe sha256, artifact metadata, warnings and geometry stats.
   Artifact byte size and triangle count must be positive, and each minimum
   geometry bound must be no greater than its corresponding maximum.
4. Requires the completion's engine and prop to echo the submitted request.
5. Requires exactly one artifact named `output.stl` with kind `stl`, then matches
   its artifact id, sha256 and byte size to the ingested model asset.

`HonkboxOpenScadManifestError` reports missing, unsafe, malformed or mismatched
completion evidence. Honkbox publishes the manifest after durable artifact
publication and before the terminal `done` record.

## Ownership and limits

Loop-lore owns intent, authorization, approval, branch/source identity,
`DevelopmentRun`, immutable asset versions, save grants, capability selection,
UI and retry policy. Honkbox owns discovery/version probes, the closed recipe,
admission, process supervision, timeout/cancel, logs, staged artifacts,
manifest-last publication and artifact identity.

The boundary follows
[`SOL-blender-job-boundary-and-contract`](/.plan/tickets/SOL-blender-job-boundary-and-contract.md).
The STL can feed
[`TASK-mesh-qa-and-repair-chain`](/.plan/tickets/TASK-mesh-qa-and-repair-chain.md);
immutable identity and provenance follow
[`TASK-asset-versioning`](/.plan/tickets/TASK-asset-versioning.md).

This integration does **not** provide MCP transport or an MCP Tasks ledger, a
local OpenSCAD subprocess, engine import/build or export packaging, printer
actuation, native CAD round-trip, mesh repair, automatic tool installation or a
generic command/script proxy.