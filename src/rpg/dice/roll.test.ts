// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { rollD20WithAdvantage, rollDice, rollDie, rollMultiple, } from "./roll";
import { AdvantageMode, } from "./types";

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

describe("rpg/dice/roll (0% → real logic test)", () => {
  it("rollDie(6) returns value between 1 and 6 inclusive", () => {
    for (let i = 0; i < 20; i++) {
      const result = rollDie(6,);
      expect(result,).toBeGreaterThanOrEqual(1,);
      expect(result,).toBeLessThanOrEqual(6,);
    }
  });

  it("rollDie(20) returns value between 1 and 20 inclusive", () => {
    const result = rollDie(20,);
    expect(result,).toBeGreaterThanOrEqual(1,);
    expect(result,).toBeLessThanOrEqual(20,);
  });

  it("rollDie(100) returns value between 1 and 100 inclusive", () => {
    const r = rollDie(100,);
    expect(r,).toBeGreaterThanOrEqual(1,);
    expect(r,).toBeLessThanOrEqual(100,);
  });

  // ── Edge cases ──────────────────────────────────────────────

  it("rollDie with negative sides throws RangeError", () => {
    expect(() => rollDie(-1 as unknown as 4,)).toThrow(RangeError,);
  });

  it("rollDie(0) throws RangeError", () => {
    expect(() => rollDie(0 as unknown as 4,)).toThrow(RangeError,);
  });

  it("rollDie with string sides throws RangeError", () => {
    expect(() => rollDie("6" as unknown as 4,)).toThrow(RangeError,);
  });

  it("rollDie with NaN sides throws RangeError", () => {
    expect(() => rollDie(NaN as unknown as 4,)).toThrow(RangeError,);
  });

  it("rollDie with Infinity sides throws RangeError", () => {
    expect(() => rollDie(Infinity as unknown as 4,)).toThrow(RangeError,);
  });

  it("rejection sampling retries residues at or above the limit", async () => {
    // 2^32 % 100 is 96, so 0xffff_ffff is rejected and 41 yields 42.
    const calls = await withForcedDieSequence([0xffff_ffff, 41,], () => {
      expect(rollDie(100,),).toBe(42,);
    },);

    expect(calls,).toBe(2,);
  });
});

// ── Seeded crypto stub for rollDice / rollMultiple / rollD20WithAdvantage ────

const ORIGINAL_CRYPTO = globalThis.crypto;
let rollQueue: number[] = [];

/** Seed the entropy source so multi-die rolls become deterministic. */
function seedRolls(...values: number[]): void {
  rollQueue = [...values,];
  globalThis.crypto = {
    getRandomValues(array: Uint32Array,): Uint32Array {
      for (let i = 0; i < array.length; i++) { array[i] = rollQueue.shift()!; }
      return array;
    },
  } as unknown as Crypto;
}

afterEach(() => {
  globalThis.crypto = ORIGINAL_CRYPTO;
  rollQueue = [];
},);

describe("rollMultiple", () => {
  it("returns an empty array for count 0", () => {
    expect(rollMultiple(0, 6,),).toEqual([],);
  });

  it("returns exactly `count` faces, each an integer in [1, sides]", () => {
    const rolls = rollMultiple(5, 20,);
    expect(rolls.length,).toBe(5,);
    for (const r of rolls) {
      expect(Number.isInteger(r,),).toBe(true,);
      expect(r >= 1 && r <= 20,).toBe(true,);
    }
  });
});

describe("rollD20WithAdvantage", () => {
  it("advantage keeps the higher of two raw rolls", () => {
    seedRolls(4, 11,);
    const result = rollD20WithAdvantage(AdvantageMode.Advantage,);
    expect(result.value,).toBe(12,);
    expect(result.rawRolls,).toEqual([5, 12,],);
    expect(result.natural20,).toBe(false,);
    expect(result.natural1,).toBe(false,);
  });

  it("disadvantage keeps the lower of two raw rolls", () => {
    seedRolls(4, 11,);
    const result = rollD20WithAdvantage(AdvantageMode.Disadvantage,);
    expect(result.value,).toBe(5,);
    expect(result.rawRolls,).toEqual([5, 12,],);
  });

  it("flags natural 20 only when the KEPT die is 20", () => {
    seedRolls(19, 2,);
    expect(rollD20WithAdvantage(AdvantageMode.Advantage,).natural20,).toBe(true,);
    seedRolls(19, 2,);
    expect(rollD20WithAdvantage(AdvantageMode.Disadvantage,).natural20,).toBe(false,);
  });

  it("flags natural 1 only when the KEPT die is 1", () => {
    seedRolls(0, 6,);
    expect(rollD20WithAdvantage(AdvantageMode.Disadvantage,).natural1,).toBe(true,);
    seedRolls(0, 6,);
    expect(rollD20WithAdvantage(AdvantageMode.Advantage,).natural1,).toBe(false,);
  });

  it("normal mode rolls a single die and reports it as the only raw roll", () => {
    seedRolls(16,);
    const result = rollD20WithAdvantage(AdvantageMode.Normal,);
    expect(result.value,).toBe(17,);
    expect(result.rawRolls,).toEqual([17,],);
    expect(result.advantageMode,).toBe(AdvantageMode.Normal,);
  });
});

describe("rollDice", () => {
  it("sums count dice and applies the modifier", () => {
    seedRolls(1, 4,);
    const result = rollDice(6, 2, 3,);
    expect(result.dice.length,).toBe(2,);
    expect(result.rawTotal,).toBe(7,);
    expect(result.modifier,).toBe(3,);
    expect(result.total,).toBe(10,);
    expect(result.advantageMode,).toBe(AdvantageMode.Normal,);
    expect(result.natural20,).toBe(false,);
    expect(result.natural1,).toBe(false,);
  });

  it("clamps the final total at a minimum of 1", () => {
    seedRolls(1,);
    const result = rollDice(6, 1, -100,);
    expect(result.rawTotal,).toBe(2,);
    expect(result.total,).toBe(1,);
  });

  it("with defaulted count and modifier, total equals rawTotal", () => {
    seedRolls(4,);
    const result = rollDice(6,);
    expect(result.total,).toBe(result.rawTotal,);
  });

  it("exploding dice roll an extra exploded die when a face hits max", () => {
    seedRolls(5, 3,);
    const result = rollDice(6, 1, 0, AdvantageMode.Normal, true,);
    expect(result.dice,).toEqual([
      { sides: 6, value: 6, exploded: false, },
      { sides: 6, value: 4, exploded: true, },
    ],);

    expect(result.rawTotal,).toBe(10,);
  });

  it("a non-max face never explodes", () => {
    seedRolls(4,);
    const result = rollDice(6, 1, 0, AdvantageMode.Normal, true,);
    expect(result.dice.length,).toBe(1,);
    expect(result.dice[0]!.exploded,).toBe(false,);
  });

  it("d20 advantage rolls two dice, keeps one, and ignores count", () => {
    seedRolls(2, 14,);
    const result = rollDice(20, 4, 2, AdvantageMode.Advantage,);
    expect(result.dice.length,).toBe(2,);
    expect(result.rawTotal,).toBe(15,);
    expect(result.total,).toBe(17,);
    expect(result.advantageMode,).toBe(AdvantageMode.Advantage,);
    expect(result.natural20,).toBe(false,);
  });

  it("d20 with a large negative modifier still clamps at 1 and flags natural 1", () => {
    seedRolls(0, 1,);
    const result = rollDice(20, 1, -50, AdvantageMode.Disadvantage,);
    expect(result.rawTotal,).toBe(1,);
    expect(result.total,).toBe(1,);
    expect(result.natural1,).toBe(true,);
  });

  it("natural20 is set for a plain d20 max roll", () => {
    seedRolls(19,);
    const result = rollDice(20,);
    expect(result.natural20,).toBe(true,);
    expect(result.natural1,).toBe(false,);
  });

  it("natural1 is only reported for a single plain d20 die", () => {
    seedRolls(0, 0,);
    const result = rollDice(20, 2,);
    expect(result.natural1,).toBe(false,);
    expect(result.rawTotal,).toBe(2,);
  });

  it("throws RangeError for a sides value outside the crypto integer domain", () => {
    expect(() => rollDice(0 as unknown as 6,)).toThrow(RangeError,);
    expect(() => rollDice(-4 as unknown as 6,)).toThrow(RangeError,);
  });
});
