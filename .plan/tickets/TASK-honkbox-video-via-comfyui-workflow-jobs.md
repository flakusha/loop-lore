<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox video via comfyui workflow jobs

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-image-video-scenario-studio
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

M05 (loop-lore half) from `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md`
(X1 reconciled: no dedicated video route/flag exists, but generic comfyui
workflow jobs produce MP4 today). Honkbox `features.video` is hard-false and
there is no `/v1/videos*` route, but `POST /v1/jobs/comfyui` is mounted with
MP4-producing templates (`ltx25-t2v`, `h3-t2v`, `wan21-t2v-1_3b`). Loop-lore's
video client targets the nonexistent `/videos/jobs*` shape, so honkbox video
is unreachable. Retarget the client to `/v1/jobs/comfyui` (template slots,
poll via the existing job ingest), gated on ComfyUI availability + a loadable
video template — not on `features.video`. The IVSS fragment-offload half stays
fail-closed pending an operator decision (consolidated plan bucket 3) and is
out of scope here. Optional honkbox-side additive `video_templates`
capability field is proposed ticket H3, not a prerequisite.

**Context:**

Evidence per consolidated plan M05: honkbox `capabilities.rs:337-339`
(`features.video` false), `salvo_routes/generation.rs:45` (comfyui jobs
mount), loop-lore `video.ts:26,133-185` (nonexistent `/videos/jobs*` target),
IVSS fail-closed 503 at `run-pipeline.ts:81-89`. Template weight-pinning
refusals must map to named errors, never a bare 404.

**Acceptance Criteria:**

- [x] Video-gen client submits/polls `/v1/jobs/comfyui` and ingests the MP4
      artifact; the `/videos/jobs*` shape is deleted.
- [ ] Pinned template + ComfyUI up → submit/poll/ingest MP4 end to end.
- [x] No loadable video template → named fail-closed reason, never 404.
- [ ] IVSS fragment offload unchanged (still fail-closed); tests passing;
      documentation updated.

## 2026-12-19 implementation (M05 loop-lore half)

- Client submits/polls `/v1/jobs/comfyui` and ingests the MP4 artifact;
  the `/videos/jobs*` shape is deleted (`src/integrations/honkbox/video.ts`,
  `video-gen-settle.ts` endpoint via `resolveHonkboxEndpoint`).
  Template-unavailable refusals map to named fail-closed errors, never a
  bare 404 (501 unknown-template / 409 digest / 502 unavailable).
- Unticked: the live pinned-template + ComfyUI end-to-end AC (stubbed
  tests only; no live honkbox run) and the documentation clause.
- Verification: `video.test.ts`, `video-gen-settle.test.ts`,
  `video-gen-route.test.ts` in the 607-pass combined sweep;
  `typecheck:backend` exit 0.
