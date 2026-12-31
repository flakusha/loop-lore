<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: tts-input-length-cap: reject over-long TTS input with 400

**Status:** Done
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
- [x] An over-long request returns 400 before any provider dispatch, with a message naming the limit. Wired in `src/generation/audio-prompt-route.ts`: TTS intent (`subtype === "tts"` or `voice` present) validates via `assertTtsInputWithinLimit` before quota/provider resolution; the 400 body is the `TtsInputTooLongError` message naming `TTS_INPUT_MAX_CHARS` (20000). Non-TTS keeps its 1..2000 cap and message. `audio-gen-route.ts` is ambient-only (scene tags, no TTS prompt) and stays unchanged.
- [x] A request exactly at the limit is accepted unchanged.
- [x] No silent truncation or clamping of the TTS text (reject-only validator; verbatim-return asserted in tests).
- [x] Regression test covers over-limit (400) and at-limit (accepted) inputs (`src/generation/audio-prompt-profiles.test.ts` resolver gate cases + `src/generation/audio-prompt-route.test.ts` route cases: over-limit 400 with provider not called, at-limit verbatim, non-TTS 2000 parity, subtype `tts` without voice).
- [x] Tests passing, docs updated. Focused suites pass (35/35 across `audio-prompt-route.test.ts`, `audio-prompt-profiles.test.ts`, `audio-prompt-templates.test.ts`); no durable user-facing doc describes the audio prompt cap and generated `docs/reference/api.md` is unchanged (no route schema/detail change).

## Status Notes

- Validator lives at the profile seam (`audio-prompt-profiles.ts`) next to the profile rows; `resolveAudioProfile` gained an optional `ttsInput` option so the profile-resolution path enforces the cap the moment the (reserved) route passes text through it — wiring is then a one-field change.
- Reject-not-clamp mirrors the honkbox `cfg_scale` rule; the error message names the limit.
- Verification (targeted only, per wave rules): `bun test src/generation/audio-prompt-profiles.test.ts src/generation/audio-prompt-templates.test.ts` — 18 pass / 0 fail; eslint + dprint clean on the three changed files.
- Route wiring: `handleAudioGeneration` derives `wantsTts = req.voice !== undefined || req.subtype === "tts"` (reused for provider selection) and validates the raw prompt length via `assertTtsInputWithinLimit` before the storage quota gate and provider resolution; over-limit returns 400 with the validator message naming 20000, at-limit passes through without truncation, and non-TTS keeps the 1..2000 cap/message. `src/generation/audio-gen-route.ts` verified ambient-only (tags/mood; no TTS prompt or voice) and left unchanged. `docs/reference/api.md` needs no regeneration (no route detail/schema change).
- Verification (after last edit): `bun test --isolate src/generation/audio-prompt-route.test.ts src/generation/audio-prompt-profiles.test.ts src/generation/audio-prompt-templates.test.ts` — 35 pass / 0 fail.\n- **Status note (2026-12-31 reconcile):** landed on dev as `2728a703d` (`fix(audio): cap TTS prompt length on route`); status flipped to Done. Force-finalize skipped Step 2/3 gates, so full `bun run check` was not re-run on dev — caveat recorded here, targeted suites green in `FIXED-next-1231i.md`.
