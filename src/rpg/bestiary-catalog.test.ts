// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";

import {
  BESTIARY_CATEGORIES,
  parseBestiaryBehaviour,
  validateBestiaryBehaviour,
  validateBestiaryCategory,
} from "./bestiary-catalog";

const valid = {
  aggressiveness: 0.8,
  intellect: 0.2,
  friendliness: 0,
  diet: "carrion",
  schedule: "nocturnal",
  territorial: true,
  pack: 3,
};

describe("bestiary catalog validation", () => {
  test("BESTIARY_CATEGORIES is the three-entry vocabulary", () => {
    expect(BESTIARY_CATEGORIES,).toEqual(["flora", "fauna", "monster",],);
    for (const category of BESTIARY_CATEGORIES) {
      expect(validateBestiaryCategory(category,),).toBe(true,);
    }
  });

  test("accepts the category vocabulary and rejects everything else", () => {
    expect(validateBestiaryCategory("flora",),).toBe(true,);
    expect(validateBestiaryCategory("fauna",),).toBe(true,);
    expect(validateBestiaryCategory("monster",),).toBe(true,);
    expect(validateBestiaryCategory("npc",),).toBe(false,);
    expect(validateBestiaryCategory("",),).toBe(false,);
    expect(validateBestiaryCategory(7,),).toBe(false,);
    expect(validateBestiaryCategory(null,),).toBe(false,);
  });

  test("accepts a well-shaped behaviour profile", () => {
    expect(validateBestiaryBehaviour(valid,),).toBe(true,);
    expect(parseBestiaryBehaviour(JSON.stringify(valid,),),).toEqual(valid,);
  });

  test("rejects bad behaviour shapes", () => {
    expect(validateBestiaryBehaviour(null,),).toBe(false,);
    expect(validateBestiaryBehaviour([valid,],),).toBe(false,);
    expect(validateBestiaryBehaviour({ ...valid, aggressiveness: 1.5, },),).toBe(false,);
    expect(validateBestiaryBehaviour({ ...valid, intellect: "high", },),).toBe(false,);
    expect(validateBestiaryBehaviour({ ...valid, diet: "", },),).toBe(false,);
    expect(validateBestiaryBehaviour({ ...valid, territorial: 1, },),).toBe(false,);
    expect(validateBestiaryBehaviour({ ...valid, pack: 0, },),).toBe(false,);
    const { pack: _pack, ...missingPack } = valid;
    expect(validateBestiaryBehaviour(missingPack,),).toBe(false,);
  });

  test("parseBestiaryBehaviour returns null for non-JSON and invalid shapes", () => {
    expect(parseBestiaryBehaviour("not json",),).toBeNull();
    expect(parseBestiaryBehaviour(JSON.stringify({ aggressiveness: 2, },),),).toBeNull();
    expect(parseBestiaryBehaviour(42,),).toBeNull();
  });
});
