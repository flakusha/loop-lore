<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: Honkbox TTS sends engine family as voice

**Status:** In Progress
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

- [x] No family string is ever sent on the wire as `voice` (fallback deleted;
      omitting the field selects the server default).
- [ ] Bounded cached voices read runs in audio registration; picker hidden
      when the voices list is empty.
- [ ] Stale-voice errors surface verbatim; tests passing; documentation
      updated.

## 2026-12-19 implementation (M16 wire half)

- `honkbox-tts.ts` no longer sends the engine-family label as `voice`
  (omitted by default; server default applies); cached bounded
  `GET /v1/audio/voices` discovery runs at audio registration
  (`engine.ts` `discoverHonkboxVoices`), failure degrades to no voices.
- Unticked: picker-hidden-when-empty (no picker UI consumer) and the
  documentation clause. Stale-voice server errors still surface verbatim
  via the existing error detail path.
- Verification: `honkbox-tts.test.ts` (no family string on the wire) in
  the 607-pass combined sweep; `typecheck:backend` exit 0.
