// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure helper tests for faction diplomacy (factions-relationships.ts) - no
 * database. The DB-backed setRelationship flow lives elsewhere.
 */
import { describe, expect, test, } from "bun:test";
import { FactionError, } from "./factions";
import type { FactionDiplomaticStatus, } from "./factions";
import { clampStanding, normalizePair, statusForStanding, } from "./factions-relationships";

describe("normalizePair", () => {
  test("orders the pair canonically regardless of argument order", () => {
    const forward = normalizePair("faction-a", "faction-b",);
    const reversed = normalizePair("faction-b", "faction-a",);
    expect(forward,).toEqual(["faction-a", "faction-b",],);
    expect(reversed,).toEqual(["faction-a", "faction-b",],);
    expect(reversed,).toEqual(forward,);
  });

  test("compares ids lexicographically", () => {
    expect(normalizePair("b", "a",),).toEqual(["a", "b",],);
    expect(normalizePair("10", "2",),).toEqual(["10", "2",],);
  });

  test("throws FactionError invalid-input for a self-pair", () => {
    expect(() => normalizePair("faction-a", "faction-a",)).toThrow(FactionError,);
    try {
      normalizePair("faction-a", "faction-a",);
      expect.unreachable();
    } catch (error) {
      expect(error,).toBeInstanceOf(FactionError,);
      expect((error as FactionError).code,).toBe("invalid-input",);
      expect((error as FactionError).message,).toBe("a faction cannot have a relationship with itself",);
    }
  });
});

describe("statusForStanding", () => {
  test("resolves exactly at every floor in STATUS_BY_FLOOR", () => {
    const cases: readonly [number, FactionDiplomaticStatus,][] = [
      [100, "allied",],
      [60, "allied",],
      [59, "friendly",],
      [20, "friendly",],
      [19, "neutral",],
      [-20, "neutral",],
      [-21, "unfriendly",],
      [-60, "unfriendly",],
      [-61, "hostile",],
      [-100, "hostile",],
    ];

    for (const [standing, expected,] of cases) {
      expect(statusForStanding(standing,),).toBe(expected,);
    }
  });
});

describe("clampStanding", () => {
  test("clamps to the -100..100 column range and passes in-range values through", () => {
    expect(clampStanding(-150,),).toBe(-100,);
    expect(clampStanding(-100,),).toBe(-100,);
    expect(clampStanding(0,),).toBe(0,);
    expect(clampStanding(42,),).toBe(42,);
    expect(clampStanding(100,),).toBe(100,);
    expect(clampStanding(150,),).toBe(100,);
  });
});
