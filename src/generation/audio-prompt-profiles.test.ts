// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the TTS input length cap in `audio-prompt-profiles.ts`:
 * reject-not-clamp at the profile seam — over-limit input throws naming the
 * limit, at-limit input passes, and input is never truncated.
 */
import { describe, expect, test, } from "bun:test";
import {
  assertTtsInputWithinLimit,
  DEFAULT_AUDIO_PROFILE_REGISTRY,
  TTS_INPUT_MAX_CHARS,
  TtsInputTooLongError,
} from "./audio-prompt-profiles";
import { resolveAudioProfile, } from "./audio-prompt-templates";

describe("assertTtsInputWithinLimit", () => {
  test("accepts input exactly at the limit, unchanged", () => {
    const atLimit = "a".repeat(TTS_INPUT_MAX_CHARS,);
    expect(assertTtsInputWithinLimit(atLimit,),).toBe(atLimit,);
    expect(assertTtsInputWithinLimit(atLimit,).length,).toBe(TTS_INPUT_MAX_CHARS,);
  });

  test("rejects over-limit input with the limit named", () => {
    const over = "a".repeat(TTS_INPUT_MAX_CHARS + 1,);
    try {
      assertTtsInputWithinLimit(over,);
      throw new Error("expected TtsInputTooLongError",);
    } catch (error) {
      expect(error,).toBeInstanceOf(TtsInputTooLongError,);
      const tooLong = error as TtsInputTooLongError;
      expect(tooLong.length,).toBe(TTS_INPUT_MAX_CHARS + 1,);
      expect(tooLong.maxChars,).toBe(TTS_INPUT_MAX_CHARS,);
      expect(tooLong.message,).toContain(String(TTS_INPUT_MAX_CHARS,),);
    }
  });

  test("never truncates: input within the limit is returned verbatim", () => {
    const text = "Speak éxactly this—ünsimplified ✓ string";
    expect(assertTtsInputWithinLimit(text,),).toBe(text,);
    expect(assertTtsInputWithinLimit(text,).length,).toBe(text.length,);
  });
});

describe("resolveAudioProfile ttsInput gate", () => {
  test("rejects over-limit ttsInput before resolving the profile", () => {
    const over = "a".repeat(TTS_INPUT_MAX_CHARS + 1,);
    expect(() => resolveAudioProfile("tts", "balanced", { ttsInput: over, },)).toThrow(TtsInputTooLongError,);
  });

  test("accepts at-limit ttsInput and resolves the default profile", () => {
    const atLimit = "b".repeat(TTS_INPUT_MAX_CHARS,);
    const resolved = resolveAudioProfile("tts", "balanced", { ttsInput: atLimit, },);
    expect(resolved.resolvedProfileId,).toBe(DEFAULT_AUDIO_PROFILE_REGISTRY.defaultProfileId,);
  });
});
