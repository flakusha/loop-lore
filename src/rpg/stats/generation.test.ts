// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { pointBuy, rollStats4d6, standardArray, statBlockFromArray, } from "./generation";
import type { AbilityName, StatBlock, } from "./types";

describe("pointBuy", () => {
  it("accepts a standard-array allocation that spends exactly 27 points", () => {
    expect(pointBuy({ str: 7, dex: 6, con: 5, int: 4, wis: 2, cha: 0, },),).toEqual(
      {
        str: 15,
        dex: 14,
        con: 13,
        int: 12,
        wis: 10,
        cha: 8,
      } satisfies StatBlock,
    );
  });

  it("defaults omitted abilities to 8 and accepts the 15/15/15/8/8/8 spread", () => {
    expect(pointBuy({ str: 7, dex: 7, con: 7, } as Record<AbilityName, number>,),).toEqual({
      str: 15,
      dex: 15,
      con: 15,
      int: 8,
      wis: 8,
      cha: 8,
    },);
  });

  it("rejects allocations that overspend or underspend the 27-point budget", () => {
    expect(pointBuy({ str: 7, dex: 7, con: 7, int: 1, wis: 0, cha: 0, },),).toBeNull();
    expect(pointBuy({ str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0, },),).toBeNull();
  });

  it("rejects stat values outside the 8..15 table bounds", () => {
    expect(pointBuy({ str: 8, dex: 6, con: 5, int: 4, wis: 2, cha: 0, },),).toBeNull();
    expect(pointBuy({ str: -1, dex: 0, con: 0, int: 0, wis: 0, cha: 0, },),).toBeNull();
  });
});

describe("standardArray", () => {
  it("returns the standard array and a fresh copy each call", () => {
    const first = standardArray();
    expect(first,).toEqual([15, 14, 13, 12, 10, 8,],);
    first.push(99,);
    expect(standardArray(),).toEqual([15, 14, 13, 12, 10, 8,],);
  });
});

describe("statBlockFromArray", () => {
  it("assigns values to abilities in order", () => {
    expect(statBlockFromArray([15, 14, 13, 12, 10, 8,],),).toEqual({
      str: 15,
      dex: 14,
      con: 13,
      int: 12,
      wis: 10,
      cha: 8,
    },);
  });

  it("defaults missing values to 10 and ignores extras", () => {
    expect(statBlockFromArray([],),).toEqual({ str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, },);
    expect(statBlockFromArray([16, 12,],),).toEqual({ str: 16, dex: 12, con: 10, int: 10, wis: 10, cha: 10, },);
    expect(statBlockFromArray([15, 14, 13, 12, 10, 8, 99,],),).toEqual({
      str: 15,
      dex: 14,
      con: 13,
      int: 12,
      wis: 10,
      cha: 8,
    },);
  });

  it("preserves explicit zero values instead of defaulting them", () => {
    expect(statBlockFromArray([0, 0, 0, 0, 0, 0,],),).toEqual({ str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0, },);
  });
});

describe("rollStats4d6", () => {
  it("returns six sorted integer scores within 3..18", () => {
    const values = rollStats4d6();
    expect(values,).toHaveLength(6,);
    for (const value of values) {
      expect(Number.isInteger(value,),).toBe(true,);
      expect(value,).toBeGreaterThanOrEqual(3,);
      expect(value,).toBeLessThanOrEqual(18,);
    }

    expect(values,).toEqual([...values,].sort((a, b,) => b - a),);
  });
});
