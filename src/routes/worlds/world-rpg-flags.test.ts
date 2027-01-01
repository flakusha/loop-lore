// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct behavioural tests for the world RPG flag helpers. */
import { describe, expect, test, } from "bun:test";
import { applyRpgUpdates, rpgCreateFlags, toRpgFlag, } from "./world-rpg-flags";

const MECHANICS = [
  "dice",
  "checks",
  "combat",
  "xp",
  "loot",
  "economy",
  "trading",
  "theft",
  "quests",
  "skills",
] as const;
const KEYS = ["rpg_enabled", ...MECHANICS.map((mechanic,) => `rpg_${mechanic}`),] as const;

describe("toRpgFlag", () => {
  test("maps true/1 to 1 and false/0 to 0", () => {
    expect(toRpgFlag(true,),).toBe(1,);
    expect(toRpgFlag(1,),).toBe(1,);
    expect(toRpgFlag(false,),).toBe(0,);
    expect(toRpgFlag(0,),).toBe(0,);
  });

  test("returns null for anything else", () => {
    for (const value of [undefined, null, "true", "1", "", 2, -1, {}, [],]) {
      expect(toRpgFlag(value,),).toBeNull();
    }
  });
});

describe("rpgCreateFlags", () => {
  test("default-on arms safe mechanics and emits only RPG keys (theft stays off)", () => {
    expect(rpgCreateFlags({ rpgEnabled: true, },),).toEqual({
      rpg_enabled: 1,
      rpg_dice: 1,
      rpg_checks: 1,
      rpg_combat: 1,
      rpg_xp: 1,
      rpg_loot: 1,
      rpg_economy: 1,
      rpg_trading: 1,
      rpg_theft: 0,
      rpg_quests: 1,
      rpg_skills: 1,
    },);

    expect(Object.keys(rpgCreateFlags({ rpgEnabled: true, extra: "ignored", },),).sort(),)
      .toEqual([...KEYS,].sort(),);
  });

  test("default-off leaves every mechanic off", () => {
    for (const flags of [rpgCreateFlags({},), rpgCreateFlags({ rpgEnabled: false, },),]) {
      expect(flags,).toEqual({
        rpg_enabled: 0,
        rpg_dice: 0,
        rpg_checks: 0,
        rpg_combat: 0,
        rpg_xp: 0,
        rpg_loot: 0,
        rpg_economy: 0,
        rpg_trading: 0,
        rpg_theft: 0,
        rpg_quests: 0,
        rpg_skills: 0,
      },);
    }
  });

  test("explicit per-mechanic values override the default", () => {
    const flags = rpgCreateFlags({ rpgEnabled: 1, rpgDice: false, rpgCombat: 0, rpgTheft: true, },);
    expect(flags,).toEqual({
      rpg_enabled: 1,
      rpg_dice: 0,
      rpg_checks: 1,
      rpg_combat: 0,
      rpg_xp: 1,
      rpg_loot: 1,
      rpg_economy: 1,
      rpg_trading: 1,
      rpg_theft: 1,
      rpg_quests: 1,
      rpg_skills: 1,
    },);

    const offWithOptIn = rpgCreateFlags({ rpgEnabled: 0, rpgXp: true, },);
    expect(offWithOptIn.rpg_enabled,).toBe(0,);
    expect(offWithOptIn.rpg_xp,).toBe(1,);
    expect(offWithOptIn.rpg_dice,).toBe(0,);
  });
});

describe("applyRpgUpdates", () => {
  test("master switch arms safe mechanics, then per-mechanic flags refine (theft stays opt-in)", () => {
    const updates: Record<string, unknown> = {};
    applyRpgUpdates({ rpgEnabled: 1, rpgDice: 0, rpgQuests: false, }, updates,);
    expect(updates,).toEqual({
      rpg_enabled: 1,
      rpg_dice: 0,
      rpg_checks: 1,
      rpg_combat: 1,
      rpg_xp: 1,
      rpg_loot: 1,
      rpg_economy: 1,
      rpg_trading: 1,
      rpg_quests: 0,
      rpg_skills: 1,
    },);

    expect(Object.keys(updates,).sort(),).toEqual([...KEYS.filter((k,) => k !== "rpg_theft"),].sort(),);
  });

  test("an explicit rpgEnabled: 0 disarms all mechanics", () => {
    const updates: Record<string, unknown> = {};
    applyRpgUpdates({ rpgEnabled: 0, }, updates,);
    expect(updates,).toEqual(Object.fromEntries(KEYS.map((key,) => [key, 0,]),),);
  });

  test("a bare mechanic opt-in arms the master without touching other mechanics", () => {
    const updates: Record<string, unknown> = {};
    applyRpgUpdates({ rpgSkills: true, }, updates,);
    expect(updates,).toEqual({ rpg_enabled: 1, rpg_skills: 1, },);
  });

  test("a bare theft opt-in arms master but does not arm other mechanics", () => {
    const updates: Record<string, unknown> = {};
    applyRpgUpdates({ rpgTheft: true, }, updates,);
    expect(updates,).toEqual({ rpg_enabled: 1, rpg_theft: 1, },);
  });

  test("an explicit master false wins over a same-request mechanic opt-in", () => {
    const updates: Record<string, unknown> = {};
    applyRpgUpdates({ rpgEnabled: false, rpgLoot: 1, }, updates,);
    expect(updates.rpg_enabled,).toBe(0,);
    expect(updates.rpg_loot,).toBe(1,);
    expect(updates.rpg_dice,).toBe(0,);
    expect(updates.rpg_theft,).toBe(0,);
  });

  test("ignores unrecognized values and preserves unrelated update keys", () => {
    const updates: Record<string, unknown> = { name: "New World", };
    applyRpgUpdates({ rpgEnabled: "true", rpgDice: "1", rpgXp: 2, }, updates,);
    expect(updates,).toEqual({ name: "New World", },);
  });
});
