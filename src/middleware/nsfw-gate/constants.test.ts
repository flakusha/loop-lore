// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** NSFW gate constants surface. */
import { describe, expect, test, } from "bun:test";
import { isNsfwRating, NSFW_INTIMACY_THRESHOLD, NSFW_RATINGS, } from "./constants";

describe("nsfw-gate constants", () => {
  test("NSFW_RATINGS lists the four age-gated rating levels", () => {
    expect(NSFW_RATINGS,).toEqual([
      "nsfw_mild",
      "nsfw_moderate",
      "nsfw_intense",
      "nsfw_extreme",
    ],);
  });

  test("isNsfwRating agrees with the NSFW_RATINGS set", () => {
    for (const rating of NSFW_RATINGS) {
      expect(isNsfwRating(rating,),).toBe(true,);
    }

    expect(isNsfwRating("safe",),).toBe(false,);
  });

  test("NSFW_INTIMACY_THRESHOLD stays at the documented floor", () => {
    expect(NSFW_INTIMACY_THRESHOLD,).toBe(40,);
  });
});
