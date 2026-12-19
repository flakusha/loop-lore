<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: TTS Voice Narration

**Status:** Done
**Priority:** medium
**Effort:** Medium
**Epic:** epic-perspective-narration-voice
**Summary:** Audio generation accepts optional per-request voice, speaker, and emotion fields and forwards them to TTS providers while preserving existing provider defaults when unset.
**Context:** R4 from PLAN-gap-closure-2026-12-19. The /voice slash command only emits an action; it does not carry per-request voice fields. AudioGenRequest and POST /api/v1/generation/audio lacked optional voice/speaker/emotion fields.
**Acceptance Criteria:** Optional voice/speaker/emotion fields are validated at the audio route, forwarded when set, omitted when unset, and per-request voice overrides provider defaults.

## Context

Audio generation stores a provider voice only in provider factory options. Callers cannot select a voice, speaker, or emotion for one request, and the audio route drops such fields. This ticket adds optional per-request fields to the shared request contract and wire mapping; omitted or blank fields leave provider payloads unchanged.

## Scope

- `src/generation/audio/types.ts`: add optional `voice`, `speaker`, and `emotion` to `AudioGenRequest`.
- `src/generation/audio-prompt-route.ts`: accept, trim, validate (string, max 128 chars), and forward set fields to the resolved provider; reject invalid values with HTTP 400 before dispatch.
- `src/generation/audio/providers/honkbox-tts.ts`: per-request `voice` overrides the factory/probed default; omit override when blank/unset.
- `src/generation/audio/providers/openrouter-tts.ts`: per-request `voice` overrides the configured voice; omit override when blank/unset.
- Route/provider tests: explicit values reach the provider; omitted/blank fields preserve existing defaults; invalid values 400 without provider calls.

## Acceptance Criteria

- [x] `AudioGenRequest` and the audio route body accept optional `voice`, `speaker`, and `emotion` string fields.
- [x] Route trims set fields and bounds them to 128 characters; non-string or over-long values return HTTP 400 before provider dispatch.
- [x] Omitted, null, or blank fields are absent from the provider request (no `undefined`/empty keys).
- [x] Honkbox and OpenRouter TTS providers use a set per-request `voice` instead of the factory/default voice; absent request voice preserves existing payload behavior.
- [x] `speaker` and `emotion` ride on `AudioGenRequest` for supporting providers; providers whose wire contract only defines `voice` do not send unknown wire keys.
- [x] Focused audio route and provider tests cover explicit values, omitted/blank defaults, validation failures, and per-request voice override.

## Notes

- `POST /v1/synthesize` (honkbox) and `POST /audio/speech` (OpenRouter) only define `voice` in their wire contracts; `speaker` and `emotion` are forwarded on the request object for future supporting providers.

## Resolution

Closed 2026-12-19: implemented by wave-W-1219 (structured `voice` direction on `AudioGenRequest`, route validation via `parseVoice`, per-provider `speaker` wire mapping with segment confinement). Restored during force-queue reconciliation because the index entry outlived the deleted ticket file (phantom); status flipped to Done to match the landed implementation.
