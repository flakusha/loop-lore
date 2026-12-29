// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";

import {
  BESTIARY_CATEGORIES,
  parseBestiaryBehaviour,
  parseRepopulationRule,
  REPOPULATION_MODES,
  type RepopulationRule,
  validateBestiaryBehaviour,
  validateBestiaryCategory,
  validateRepopulationRule,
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

describe("repopulation rule validation", () => {
  const valid: RepopulationRule = {
    mode: "circadian",
    interval: 10,
    cap: 5,
    probabilityPerTick: 0.5,
  };

  test("REPOPULATION_MODES is the five-entry epic vocabulary", () => {
    expect(REPOPULATION_MODES,).toEqual(
      ["circadian", "seasonal", "harvest-regrowth", "manual", "ecology",],
    );

    for (const mode of REPOPULATION_MODES) {
      expect(validateRepopulationRule({ ...valid, mode, },),).toBe(true,);
    }
  });

  test("accepts a well-shaped rule with every field", () => {
    expect(validateRepopulationRule(valid,),).toBe(true,);
    expect(validateRepopulationRule({ ...valid, cap: 0, },),).toBe(true,);
    expect(validateRepopulationRule({ ...valid, probabilityPerTick: 1, },),).toBe(true,);
  });

  test("rejects a rule missing any of the four required fields", () => {
    const { mode: _mode, ...noMode } = valid;
    const { interval: _interval, ...noInterval } = valid;
    const { cap: _cap, ...noCap } = valid;
    const { probabilityPerTick: _prob, ...noProb } = valid;
    expect(validateRepopulationRule(noMode,),).toBe(false,);
    expect(validateRepopulationRule(noInterval,),).toBe(false,);
    expect(validateRepopulationRule(noCap,),).toBe(false,);
    expect(validateRepopulationRule(noProb,),).toBe(false,);
  });

  test("rejects out-of-range field values", () => {
    expect(validateRepopulationRule({ ...valid, interval: 0, },),).toBe(false,);
    expect(validateRepopulationRule({ ...valid, interval: -3, },),).toBe(false,);
    expect(validateRepopulationRule({ ...valid, interval: 1.5, },),).toBe(false,);
    expect(validateRepopulationRule({ ...valid, cap: -1, },),).toBe(false,);
    expect(validateRepopulationRule({ ...valid, probabilityPerTick: 1.5, },),).toBe(false,);
    expect(validateRepopulationRule({ ...valid, probabilityPerTick: -0.1, },),).toBe(false,);
    expect(validateRepopulationRule({ ...valid, probabilityPerTick: Number.NaN, },),).toBe(false,);
  });

  test("rejects a mode outside the vocabulary and non-objects", () => {
    expect(validateRepopulationRule({ ...valid, mode: "lunar", },),).toBe(false,);
    expect(validateRepopulationRule(null,),).toBe(false,);
    expect(validateRepopulationRule([valid,],),).toBe(false,);
    expect(validateRepopulationRule("circadian",),).toBe(false,);
  });

  test("parseRepopulationRule returns the rule from generation_json", () => {
    const generation = JSON.stringify({ defaultPopulation: 2, repopulation: valid, },);
    expect(parseRepopulationRule(generation,),).toEqual(valid,);
  });

  test("parseRepopulationRule returns null for null, non-JSON, and a generation_json without the key", () => {
    expect(parseRepopulationRule(null,),).toBeNull();
    expect(parseRepopulationRule("not json",),).toBeNull();
    expect(parseRepopulationRule(JSON.stringify({ defaultPopulation: 2, },),),).toBeNull();
    expect(
      parseRepopulationRule(JSON.stringify({ repopulation: { mode: "manual", }, },),),
    ).toBeNull();
  });
});
