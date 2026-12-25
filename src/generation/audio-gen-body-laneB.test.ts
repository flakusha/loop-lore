// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Numeric body contract shared by the two audio routes: malformed numerics
 * answer 400 before any provider work, matching image-gen-body.
 */
import { expect, it, } from "bun:test";
import { AudioGenNumericBody, validateAudioGenNumericBody, } from "./audio-gen-body";
import { handleAmbientGeneration, } from "./audio-gen-route";
import { handleAudioGeneration, } from "./audio-prompt-route";

it("rejects malformed top-level bodies with 400", async () => {
  for (const body of [null, undefined, 42, "text", [],] as unknown[]) {
    const ambient = await handleAmbientGeneration(body, undefined, "user-1",);
    expect(ambient.status,).toBe(400,);
    const ambientBody = await ambient.json() as { error: string };
    expect(ambientBody.error,).toBe("Request body must be a JSON object",);

    const prompted = await handleAudioGeneration(body, undefined, "user-1",);
    expect(prompted.status,).toBe(400,);
    const promptedBody = await prompted.json() as { error: string };
    expect(promptedBody.error,).toBe("Request body must be a JSON object",);
  }
});

it("accepts valid numeric bodies directly against the schema export", () => {
  expect(AudioGenNumericBody.type,).toBe("object",);
  expect(validateAudioGenNumericBody({},).ok,).toBe(true,);
  expect(
    validateAudioGenNumericBody({ duration_sec: 30, intensity: 0.5, seconds: 12, seed: 7, },).ok,
  ).toBe(true,);
});

it("names the offending field for each malformed numeric body", () => {
  const cases: Array<[Record<string, unknown>, string,]> = [
    [{ duration_sec: "30", }, "duration_sec",],
    [{ duration_sec: Number.NaN, }, "duration_sec",],
    [{ duration_sec: 0, }, "duration_sec",],
    [{ intensity: 1.5, }, "intensity",],
    [{ intensity: Number.POSITIVE_INFINITY, }, "intensity",],
    [{ seconds: "12", }, "seconds",],
    [{ seconds: 9_999, }, "seconds",],
    [{ seed: Number.NaN, }, "seed",],
    [{ seed: "7", }, "seed",],
  ];

  for (const [extra, field,] of cases) {
    const check = validateAudioGenNumericBody(extra,);
    expect(check.ok,).toBe(false,);
    if (!check.ok) {
      expect(check.fields,).toContain(field,);
    }
  }
});
