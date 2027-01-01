// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { sortByInitiative, } from "./initiative.js";
import type { Combatant, } from "./types.js";

function combatant(id: string, initiative: number, dex: number,): Combatant {
  return {
    id,
    name: id,
    hp: 10,
    maxHp: 10,
    ac: 10,
    stats: { str: 10, dex, con: 10, int: 10, wis: 10, cha: 10, },
    level: 1,
    isNpc: false,
    initiative,
    initiativeMod: 0,
    hasActed: false,
    actions: 1,
    bonusActions: 1,
    reactions: 1,
    conditions: [],
  };
}

describe("sortByInitiative", () => {
  test("returns an empty list for no combatants", () => {
    expect(sortByInitiative([],),).toEqual([],);
  });

  test("sorts highest initiative first", () => {
    const sorted = sortByInitiative([
      combatant("low", 3, 10,),
      combatant("high", 20, 10,),
      combatant("mid", 12, 10,),
    ],);

    expect(sorted.map((c,) => c.id),).toEqual(["high", "mid", "low",],);
  });

  test("breaks ties by higher DEX score", () => {
    const sorted = sortByInitiative([combatant("slow", 12, 10,), combatant("quick", 12, 16,),],);
    expect(sorted.map((c,) => c.id),).toEqual(["quick", "slow",],);
  });

  test("keeps insertion order for full ties", () => {
    const sorted = sortByInitiative([combatant("a", 12, 12,), combatant("b", 12, 12,), combatant("c", 12, 12,),],);
    expect(sorted.map((c,) => c.id),).toEqual(["a", "b", "c",],);
  });

  test("already-sorted input stays in order", () => {
    const sorted = sortByInitiative([
      combatant("first", 18, 10,),
      combatant("second", 10, 10,),
      combatant("third", 2, 10,),
    ],);

    expect(sorted.map((c,) => c.id),).toEqual(["first", "second", "third",],);
  });

  test("reversed input is fully reordered", () => {
    const sorted = sortByInitiative([
      combatant("first", 2, 10,),
      combatant("second", 10, 10,),
      combatant("third", 18, 10,),
    ],);

    expect(sorted.map((c,) => c.id),).toEqual(["third", "second", "first",],);
  });

  test("does not mutate the input array", () => {
    const input = [combatant("low", 3, 10,), combatant("high", 20, 10,),];
    const snapshot = input.map((c,) => c.id);
    const sorted = sortByInitiative(input,);
    expect(sorted,).not.toBe(input,);
    expect(input.map((c,) => c.id),).toEqual(snapshot,);
  });
});
