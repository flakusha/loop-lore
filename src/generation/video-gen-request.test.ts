// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for the video request helpers split from
 * video-gen-route.ts: prompt bounds, quota estimate, template rendering.
 */
import { describe, expect, test, } from "bun:test";
import { ESTIMATED_VIDEO_BYTES, MAX_PROMPT, renderVideoPrompt, } from "./video-gen-request";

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
