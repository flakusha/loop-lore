// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the item power-balance drift/total helpers not exercised by
 * balance.test.ts: persisted drift parsing, and the stat-delta / drift
 * magnitude totals used by the budget validator and the admin audit.
 */

import { describe, expect, test, } from "bun:test";
import { driftTotal, parseItemDrift, statDeltaTotal, } from "./balance";
import type { ItemEffect, } from "./effects";
import type { ItemDrift, } from "./types";

describe("parseItemDrift", () => {
  test("parses a well-formed drift record", () => {
    const drift = parseItemDrift({
      statMultipliers: { str: 0.1, dex: -0.05, },
      battleUses: 3,
      lastDriftAt: "2026-12-24T00:00:00.000Z",
    },);

    expect(drift,).toEqual({
      statMultipliers: { str: 0.1, dex: -0.05, },
      battleUses: 3,
      lastDriftAt: "2026-12-24T00:00:00.000Z",
    },);
  });

  test("returns the zero drift for non-object input", () => {
    const zero: ItemDrift = { statMultipliers: {}, battleUses: 0, lastDriftAt: "", };
    expect(parseItemDrift(null,),).toEqual(zero,);
    expect(parseItemDrift(42,),).toEqual(zero,);
    expect(parseItemDrift("drift",),).toEqual(zero,);
    expect(parseItemDrift([],),).toEqual(zero,);
  });

  test("defaults missing fields", () => {
    expect(parseItemDrift({},),).toEqual({ statMultipliers: {}, battleUses: 0, lastDriftAt: "", },);
    expect(parseItemDrift({ battleUses: 7, },),).toEqual({ statMultipliers: {}, battleUses: 7, lastDriftAt: "", },);
    expect(parseItemDrift({ lastDriftAt: "t1", },),).toEqual({
      statMultipliers: {},
      battleUses: 0,
      lastDriftAt: "t1",
    },);
  });

  test("keeps only finite numeric multipliers", () => {
    const drift = parseItemDrift({
      statMultipliers: { str: 0.2, dex: "oops", wis: Number.NaN, cha: 2, },
    },);

    expect(drift.statMultipliers,).toEqual({ str: 0.2, cha: 2, },);
  });

  test("handles a non-object statMultipliers payload", () => {
    expect(parseItemDrift({ statMultipliers: "all", battleUses: 1, },).statMultipliers,).toEqual({},);
    expect(parseItemDrift({ statMultipliers: null, },).statMultipliers,).toEqual({},);
  });
});

describe("statDeltaTotal", () => {
  test("sums absolute stat_delta magnitudes", () => {
    const effects: ItemEffect[] = [
      { kind: "stat_delta", stat: "str", amount: 3, },
      { kind: "stat_delta", stat: "dex", amount: -2, },
    ];

    expect(statDeltaTotal(effects,),).toBe(5,);
  });

  test("ignores non-stat_delta effects", () => {
    const effects: ItemEffect[] = [
      { kind: "on_use", action: "heal", payload: null, },
      { kind: "passive", condition: "night", payload: null, },
      { kind: "stat_delta", stat: "int", amount: 1, },
    ];

    expect(statDeltaTotal(effects,),).toBe(1,);
  });

  test("returns 0 for an empty effect list", () => {
    expect(statDeltaTotal([],),).toBe(0,);
  });
});

describe("driftTotal", () => {
  test("sums absolute multiplier magnitudes across stats", () => {
    const total = driftTotal({
      statMultipliers: { str: 0.2, dex: -0.1, wis: 0.05, },
      battleUses: 9,
      lastDriftAt: "t",
    },);

    expect(total,).toBeCloseTo(0.35, 12,);
  });

  test("returns 0 for an empty or zero-valued drift", () => {
    expect(driftTotal({ statMultipliers: {}, battleUses: 4, lastDriftAt: "", },),).toBe(0,);
    expect(driftTotal({ statMultipliers: { str: 0, }, battleUses: 0, lastDriftAt: "", },),).toBe(0,);
  });
});
