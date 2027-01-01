// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { EVAL_EMBED_DIM, hashEmbed, } from "./embed";

describe("hashEmbed", () => {
  test("is deterministic and unit-normalised", () => {
    const first = hashEmbed("the silver kettle tavern",);
    const second = hashEmbed("the silver kettle tavern",);
    expect(first.length,).toBe(EVAL_EMBED_DIM,);
    expect(Array.from(first,),).toEqual(Array.from(second,),);

    const norm = Math.sqrt(Array.from(first,).reduce((sum, value,) => sum + value * value, 0,),);
    expect(norm,).toBeCloseTo(1, 5,);
  });

  test("different text yields different vectors", () => {
    expect(Array.from(hashEmbed("tavern",),),).not.toEqual(Array.from(hashEmbed("forest",),),);
  });

  test("tokenless text embeds to zeros", () => {
    expect(Array.from(hashEmbed("   ... ",),).every((value,) => value === 0),).toBe(true,);
  });

  test("the seed is the only randomised knob", () => {
    expect(Array.from(hashEmbed("tavern", EVAL_EMBED_DIM, 1,),),).not.toEqual(
      Array.from(hashEmbed("tavern", EVAL_EMBED_DIM, 2,),),
    );
  });
});
