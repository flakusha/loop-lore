<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Honkbox audio routes for TTS STT VAD

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-tts-foundation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Scope: narration and voice dispatch plus voices admin surface; local and no-op fallback. AC: capability off keeps local behavior byte-identical. Depends: honkbox T3 release feature set with audio engine and vad.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## 2026-11-27 verification addendum

- Unblocked from Blocked: the audio engine + VAD ship in the honkbox release feature set (`crates/server/Cargo.toml`: `release = ["ocr-ocrs", "audio-vad", "audio-cpp"]`, built via `bun run install:local`; streaming STT additionally runs on fixed bounded windows without VAD). Remaining work is loop-lore-side: narration/voice dispatch, voices admin surface, local and no-op fallback with capability-off byte-identical.
