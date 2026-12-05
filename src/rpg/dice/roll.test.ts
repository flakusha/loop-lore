import { describe, expect, it, } from "bun:test";
import { rollDie, } from "./roll";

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
