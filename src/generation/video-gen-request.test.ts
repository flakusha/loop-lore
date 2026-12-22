// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for the video request helpers split from
 * video-gen-route.ts: prompt bounds, quota estimate, template rendering.
 */
import { Value, } from "@sinclair/typebox/value";
import { describe, expect, test, } from "bun:test";
import {
  ESTIMATED_VIDEO_BYTES,
  MAX_PROMPT,
  renderVideoPrompt,
  validateVideoGenNumericBody,
  VideoGenNumericBody,
} from "./video-gen-request";

describe("video-gen-request helpers", () => {
  test("bounds match the route contract", () => {
    expect(MAX_PROMPT,).toBe(2_000,);
    expect(ESTIMATED_VIDEO_BYTES,).toBe(50_000_000,);
  });

  test("renderVideoPrompt substitutes variables and trims", () => {
    expect(
      renderVideoPrompt({ body: "  fly {{where}} at {{when}} ", }, { where: "sky", when: "dawn", },),
    ).toBe("fly sky at dawn",);

    expect(renderVideoPrompt({ body: "hold {{missing}} still", }, {},),).toBe("hold  still",);
  });
});

describe("video numeric body validation", () => {
  test("VideoGenNumericBody pins the numeric constraints", () => {
    expect(Value.Check(VideoGenNumericBody, {},),).toBe(true,);
    expect(
      Value.Check(VideoGenNumericBody, {
        seconds: 5,
        frames: 10,
        width: 640,
        height: 480,
        steps: 20,
        cfgScale: 7.5,
        seed: 42,
      },),
    ).toBe(true,);

    expect(Value.Check(VideoGenNumericBody, { seconds: 0, },),).toBe(false,);
    expect(Value.Check(VideoGenNumericBody, { frames: 1.5, },),).toBe(false,);
    expect(Value.Check(VideoGenNumericBody, { width: 33, },),).toBe(false,);
  });

  test("validateVideoGenNumericBody accepts a valid body and an empty one", () => {
    expect(validateVideoGenNumericBody({},),).toEqual({ ok: true, },);
    expect(
      validateVideoGenNumericBody({
        seconds: 5,
        frames: 10,
        width: 640,
        height: 480,
        steps: 20,
        cfgScale: 7.5,
        seed: 42,
      },),
    ).toEqual({ ok: true, },);
  });

  test("validateVideoGenNumericBody names each rejected field", () => {
    const cases: [Record<string, unknown>, string[],][] = [
      [{ seconds: -1, }, ["seconds",],],
      [{ seconds: Number.NaN, }, ["seconds",],],
      [{ frames: 0, }, ["frames",],],
      [{ frames: 1.5, }, ["frames",],],
      [{ width: 31, }, ["width",],],
      [{ width: 33, }, ["width",],],
      [{ height: 31, }, ["height",],],
      [{ steps: Number.NaN, }, ["steps",],],
      [{ cfgScale: Number.POSITIVE_INFINITY, }, ["cfgScale",],],
      [{ seed: Number.NaN, }, ["seed",],],
      [{ frames: "10", }, ["frames",],],
    ];

    for (const [body, fields,] of cases) {
      expect(validateVideoGenNumericBody(body,),).toEqual({ ok: false, fields, },);
    }
  });

  test("validateVideoGenNumericBody rejects non-object input", () => {
    for (const body of [null, undefined, [], "prompt", 7,]) {
      const check = validateVideoGenNumericBody(body,);
      expect(check.ok,).toBe(false,);
      expect(check.ok ? [] : check.fields.length,).toBeGreaterThan(0,);
    }
  });
});
