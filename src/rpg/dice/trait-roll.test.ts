// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { defaultStatBlock, } from "../stats/validation.js";
import { assertTraitIds, } from "../traits/catalog.js";
import { applyTraits, minimumRollValue, rollWithTraits, } from "./trait-roll.js";

describe("minimumRollValue", () => {
  it("takes the higher floor for the same context (stack rule)", () => {
    const traits = assertTraitIds(["keen_observer",],);
    expect(minimumRollValue("check", traits,),).toBe(5,);
    expect(minimumRollValue("attack", traits,),).toBe(1,);
  });
});

describe("applyTraits", () => {
  it("composes ability bonus, skill bonus, and floor", () => {
    const stats = { ...defaultStatBlock(), cha: 14, };
    const resolved = applyTraits(stats, assertTraitIds(["silver_tongue", "keen_observer",],), {
      kind: "check",
      skill: "persuasion",
    },);

    // persuasion -> cha 14 -> +2 base, +2 silver_tongue
    expect(resolved.abilityMod,).toBe(2,);
    expect(resolved.skillMod,).toBe(2,);
    expect(resolved.rollFloor,).toBe(5,);
    expect(resolved.sourceTraits,).toContain("silver_tongue",);
  });

  it("flags save proficiency only for matching save", () => {
    const save = applyTraits(defaultStatBlock(), assertTraitIds(["iron_will",],), { kind: "save", ability: "wis", },);
    expect(save.proficiencyApplied,).toBe(true,);
    const check = applyTraits(defaultStatBlock(), assertTraitIds(["iron_will",],), {
      kind: "check",
      ability: "wis",
    },);

    expect(check.proficiencyApplied,).toBe(false,);
  });
});

/**
 * Stub `crypto.getRandomValues` with a fixed residue sequence.
 * @param values - residues handed out in call order (last value repeats)
 * @param run - assertions running under the stub
 * @returns number of `getRandomValues` calls made
 */
const withForcedDieSequence = async (values: number[], run: () => void,): Promise<number> => {
  const original = crypto.getRandomValues;
  let calls = 0;
  Object.defineProperty(crypto, "getRandomValues", {
    configurable: true,
    value: (array: Uint32Array,) => {
      array[0] = values[Math.min(calls, values.length - 1,)]!;
      calls++;
      return array;
    },
  },);

  try {
    run();
  } finally {
    Object.defineProperty(crypto, "getRandomValues", { configurable: true, value: original, },);
  }

  return calls;
};

describe("rollWithTraits", () => {
  it("floor never drops the roll below the minimum", () => {
    const stats = defaultStatBlock();
    for (let i = 0; i < 50; i++) {
      const { roll, resolved, } = rollWithTraits(stats, assertTraitIds(["keen_observer",],), { kind: "check", },);
      expect(roll.dice[0]!.value,).toBeGreaterThanOrEqual(resolved.rollFloor,);
    }
  });

  // residue r yields face r % 20 + 1 on a d20
  it("floors the kept die under disadvantage and leaves the discarded die untouched", async () => {
    const stats = defaultStatBlock();
    const traits = assertTraitIds(["keen_observer",],);

    await withForcedDieSequence([17, 2,], () => {
      const { roll, resolved, } = rollWithTraits(stats, traits, { kind: "check", }, 20, "disadvantage",);

      expect(resolved.rollFloor,).toBe(5,);
      // raw rolls 18 and 3, disadvantage keeps the 3 (dice[1])
      expect(roll.dice,).toHaveLength(2,);
      expect(roll.dice[0]!.value,).toBe(18,);
      expect(roll.dice[1]!.value,).toBe(5,);
      expect(roll.rawTotal,).toBe(5,);
      expect(roll.total,).toBe(5 + roll.modifier,);
    },);
  });

  it("floors the kept die under advantage when both dice are below the floor", async () => {
    const stats = defaultStatBlock();
    const traits = assertTraitIds(["keen_observer",],);

    await withForcedDieSequence([1, 2,], () => {
      const { roll, } = rollWithTraits(stats, traits, { kind: "check", }, 20, "advantage",);

      // raw rolls 2 and 3, advantage keeps the 3 (dice[1])
      expect(roll.dice,).toHaveLength(2,);
      expect(roll.dice[0]!.value,).toBe(2,);
      expect(roll.dice[1]!.value,).toBe(5,);
      expect(roll.rawTotal,).toBe(5,);
      expect(roll.total,).toBe(5 + roll.modifier,);
    },);
  });

  it("floors the single die in normal mode", async () => {
    const stats = defaultStatBlock();
    const traits = assertTraitIds(["keen_observer",],);

    await withForcedDieSequence([2,], () => {
      const { roll, } = rollWithTraits(stats, traits, { kind: "check", },);

      expect(roll.dice,).toHaveLength(1,);
      expect(roll.dice[0]!.value,).toBe(5,);
      expect(roll.rawTotal,).toBe(5,);
      expect(roll.total,).toBe(5 + roll.modifier,);
    },);
  });
});
