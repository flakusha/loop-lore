// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The extraction roll must stay replayable from the canonical RNG. A second
 * local PRNG would silently diverge from autonomy/story seeds, so these tests
 * drive `rollExtraction` with `src/autonomy/rng` directly.
 */
import { describe, expect, test, } from "bun:test";
import { deriveTickRng, mulberry32, } from "../autonomy/rng";
import { rollExtraction, } from "./resource-core";

describe("rollExtraction seeded replay", () => {
  test("the shared mulberry32 stream is stable for a seed", () => {
    const stream = (seed: number,) => {
      const rng = mulberry32(seed,);
      return Array.from({ length: 8, }, () => rng(),);
    };

    expect(stream(123,),).toEqual(stream(123,),);
    expect(stream(123,),).not.toEqual(stream(124,),);
  });

  test("a derived tick RNG reproduces the same d100 rolls", () => {
    const draw = (tickIndex: number,) => {
      const rng = deriveTickRng({ seed: 77, tickIndex, worldId: "world-1", },);
      return Array.from({ length: 5, }, () => rollExtraction(50, rng,).roll,);
    };

    expect(draw(3,),).toEqual(draw(3,),);
    expect(draw(3,),).not.toEqual(draw(4,),);
  });
});
