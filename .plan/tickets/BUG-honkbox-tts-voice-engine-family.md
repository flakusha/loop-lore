<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Honkbox TTS sends engine family as voice

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Epic:** epic-tts-foundation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

M16 from `.tmp/intercom/PLAN-honkbox-remaining-gaps-2026-12-18.md`:
`voice = opts.voice ?? families[0]` (`honkbox-tts.ts:76`) sends an audio
engine family name as the `voice` field, but honkbox expects exact voice ids
from `GET /v1/audio/voices`. An empty `data[]` from that endpoint means no
voices are available, not that the provider is unavailable.

**Context:**

Linked to the audio umbrella `TASK-honkbox-audio-routes-for-tts-stt-vad.md`.
Parity-matrix voices row refreshes under M08
(`TASK-honkbox-openai-compat-parity-matrix.md`).

**Acceptance Criteria:**

- [ ] No family string is ever sent on the wire as `voice` (fallback deleted;
      omitting the field selects the server default).
- [ ] Bounded cached voices read runs in audio registration; picker hidden
      when the voices list is empty.
- [ ] Stale-voice errors surface verbatim; tests passing; documentation
      updated.
