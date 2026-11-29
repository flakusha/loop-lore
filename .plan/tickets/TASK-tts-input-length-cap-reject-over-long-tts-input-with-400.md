<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: tts-input-length-cap: reject over-long TTS input with 400

**Status:** In Progress
**Priority:** high
**Effort:** Medium
**Epic:** epic-tts-foundation.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The TTS template layer `src/generation/audio-prompt-profiles.ts` (Edge / ElevenLabs / OpenAI / Piper / Bark rows) has no input cap — the loop-lore analogue of honkbox's uncapped `SpeechRequest`. Cap the TTS text input (characters, or a derived PCM duration) and reject over-long input with an explicit 400 BEFORE provider dispatch, matching the repo's reject-not-clamp policy.

**Context:**

- Seam: `src/generation/audio-prompt-profiles.ts`.
- Acceptance: an over-long request returns 400 naming the limit; the boundary value is accepted.
- Reject, never clamp — same rule honkbox applies to `cfg_scale` / `strength`.
- Epic: `epic-tts-foundation.md` (Status Not Started).

**Drift flag (for the epic owner):** parent epic `epic-audio-video-sound.md` (Status Not Started) claims no audio/video dispatch exists, but `src/generation/video-engine.ts` and `src/generation/video-gen-route.ts` do exist, and `epic-video-generation.md` is In Progress (Phase-A `33f7461de`) — the parent epic's premise is stale.

**Related:**

- `.tmp/research/honkbox-fullcycle-integration-review.md:195` (finding B4)
- honkbox `TASK-speech-input-cap.md` (Status: proposed) — the mirror ticket; rejects with 400, never clamps
- honkbox `epic-output-formats.md` (Status: proposed) — the honkbox epic that lists the mirror ticket
- `src/generation/audio-prompt-profiles.ts` (seam)

**Acceptance Criteria:**

- [x] TTS text input is capped (explicit character limit or derived PCM-duration limit) and the limit is documented in the ticket's resolution notes. Limit: `TTS_INPUT_MAX_CHARS = 20_000` characters (`src/generation/audio-prompt-profiles.ts`), documented in code + here.
- [ ] An over-long request returns 400 before any provider dispatch, with a message naming the limit. **UNTICKED:** the 400 surface lives in `src/generation/audio-prompt-route.ts` / `audio-gen-route.ts` — both RESERVED (sibling branch `feat-aux-effort-classifier`). This lane ships the pure validator `assertTtsInputWithinLimit(text)` + `TtsInputTooLongError` (message names the limit) and the `resolveAudioProfile` `ttsInput` gate; route wiring lands after that branch merges.
- [x] A request exactly at the limit is accepted unchanged.
- [x] No silent truncation or clamping of the TTS text (reject-only validator; verbatim-return asserted in tests).
- [x] Regression test covers over-limit (400) and at-limit (accepted) inputs (`src/generation/audio-prompt-profiles.test.ts` + resolver gate cases).
- [ ] Tests passing, docs updated. Tests pass (18/18 across the two touched suites); **docs AC unticked:** no user-facing doc references the TTS route behavior yet and the wiring files are reserved — no CHANGELOG bullet either, since the validator is inert until the route calls it.

## Status Notes

- Validator lives at the profile seam (`audio-prompt-profiles.ts`) next to the profile rows; `resolveAudioProfile` gained an optional `ttsInput` option so the profile-resolution path enforces the cap the moment the (reserved) route passes text through it — wiring is then a one-field change.
- Reject-not-clamp mirrors the honkbox `cfg_scale` rule; the error message names the limit.
- Verification (targeted only, per wave rules): `bun test src/generation/audio-prompt-profiles.test.ts src/generation/audio-prompt-templates.test.ts` — 18 pass / 0 fail; eslint + dprint clean on the three changed files.
