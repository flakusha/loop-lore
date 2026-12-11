// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Seeded presets are opt-in: nothing on the default path may reseed a world. */
import { describe, expect, test, } from "bun:test";
import { deriveTickRng, } from "../rng";
import { getPreset, PRESETS, } from "./presets";

describe("seeded-demo preset", () => {
  test("defaults stay unseeded; only the opt-in preset carries a seed", () => {
    expect(getPreset("seeded-demo",).seed,).toBe(20261205,);
    for (const name of ["serene", "organic", "brisk", "unlimited-stress",] as const) {
      expect(PRESETS[name].seed,).toBeNull();
    }
  });

  test("the seed replays the same skeleton twice", () => {
    const seed = getPreset("seeded-demo",).seed;
    const skeleton = () => {
      const rng = deriveTickRng({ seed, tickIndex: 0, worldId: "world-1", },);
      return Array.from({ length: 8, }, () => Math.floor(rng() * 100,) + 1,);
    };

    expect(skeleton(),).toEqual(skeleton(),);
  });
});
