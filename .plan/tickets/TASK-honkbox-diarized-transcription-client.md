<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox diarized transcription client

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-tts-foundation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

M17 from `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md`: the STT
client exposes text/segments only (`honkbox-stt.ts:22-44`), while honkbox
serves `POST /v1/audio/diarize` plus a capability (`api/audio.rs:38`,
`routes/audio_diarize.rs:27-41`). Add a thin diarized-transcription client:
explicit `{diarize?: boolean}` default false, max-overlap speaker assignment,
anonymous speaker labels. Client is buildable now; its value is gated by
operator decision O2 (audio.cpp build + weights provisioning, bucket 3 of
the consolidated plan).

**Context:**

Sibling of M16 (voices discovery) in
`BUG-honkbox-tts-voice-engine-family.md`; the bounded cached-read pattern may
be reused. Linked to `TASK-honkbox-audio-routes-for-tts-stt-vad.md`.

**Acceptance Criteria:**

- [ ] `{diarize:false}` (default) sends today's bytes unchanged.
- [ ] `{diarize:true}` returns segments with anonymous speaker labels assigned
      by max overlap.
- [ ] 501/503 from honkbox surface as named errors; tests passing;
      documentation updated.
