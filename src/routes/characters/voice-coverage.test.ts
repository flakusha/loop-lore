// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for the voice description helpers: the length ceiling,
 * settings parsing, and the attach-error mapping. Pure functions only.
 */
import { describe, expect, test, } from "bun:test";
import { readVoiceDescription, VOICE_DESCRIPTION_MAX_CHARS, voiceAttachError, } from "./voice";

describe("voice description helpers", () => {
  test("VOICE_DESCRIPTION_MAX_CHARS caps stored descriptions", () => {
    expect(VOICE_DESCRIPTION_MAX_CHARS,).toBe(2000,);
  });

  test("readVoiceDescription returns the stored description or null", () => {
    expect(readVoiceDescription(null,),).toBeNull();
    expect(readVoiceDescription("",),).toBeNull();
    expect(readVoiceDescription("not-json",),).toBeNull();
    expect(readVoiceDescription("{}",),).toBeNull();
    expect(readVoiceDescription(JSON.stringify({ voiceDescription: "   ", },),),).toBeNull();
    expect(readVoiceDescription(JSON.stringify({ voiceDescription: "warm narrator", },),),).toBe("warm narrator",);
  });

  test("voiceAttachError maps every failure reason to a status", async () => {
    const forbidden = voiceAttachError("forbidden",);
    expect(forbidden.status,).toBe(403,);
    expect(await forbidden.text(),).toContain("access denied",);

    const unsupported = voiceAttachError("unsupported-media",);
    expect(unsupported.status,).toBe(422,);
    expect(await unsupported.text(),).toContain("audio",);

    const missing = voiceAttachError("not-found",);
    expect(missing.status,).toBe(422,);
    expect(await missing.text(),).toContain("not found",);
  });
});
