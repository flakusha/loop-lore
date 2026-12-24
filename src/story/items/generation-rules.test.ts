// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { ItemTemplate, } from "../../config/sections/items/types";
import { ItemCategory, ItemRarity, } from "../../db/enums";
import type { GenerateItemsInput, } from "./generate";
import {
  buildEffects,
  clampDrift,
  RARITY_PREFIXES,
  RARITY_VALUE_MULTIPLIER,
  templateMatchesWorld,
} from "./generation-rules";

function template(overrides: Partial<ItemTemplate> = {},): ItemTemplate {
  return {
    id: "tpl-x",
    name: "Test Item",
    description: "",
    category: "weapon",
    rarity: "common",
    value: 10,
    weight: 1,
    properties: {},
    ...overrides,
  } as ItemTemplate;
}

function input(overrides: Record<string, unknown> = {},): GenerateItemsInput {
  return { worldId: "world-1", ...overrides, } as unknown as GenerateItemsInput;
}

describe("rarity tables", () => {
  test("every rarity has name prefixes and a value multiplier", () => {
    for (const rarity of Object.values(ItemRarity,)) {
      expect(RARITY_PREFIXES[rarity as ItemRarity]?.length,).toBeGreaterThan(0,);
      expect(RARITY_VALUE_MULTIPLIER[rarity as ItemRarity],).toBeGreaterThan(0,);
    }
  });

  test("value multipliers strictly increase with rarity, artifact highest", () => {
    const order = [
      ItemRarity.Common,
      ItemRarity.Uncommon,
      ItemRarity.Rare,
      ItemRarity.Epic,
      ItemRarity.Legendary,
      ItemRarity.Unique,
      ItemRarity.Artifact,
    ];

    for (let i = 1; i < order.length; i++) {
      expect(RARITY_VALUE_MULTIPLIER[order[i]!],).toBeGreaterThan(RARITY_VALUE_MULTIPLIER[order[i - 1]!],);
    }
  });
});

describe("templateMatchesWorld", () => {
  test("unscoped templates match any world", () => {
    expect(templateMatchesWorld(template(), input(),),).toBe(true,);
  });

  test("matches by world id or world name, case-insensitively", () => {
    const scoped = template({ world: "MyWorld", },);
    expect(templateMatchesWorld(scoped, input({ worldId: "myworld", },),),).toBe(true,);
    expect(templateMatchesWorld(scoped, input({ worldId: "other", worldName: "MYWORLD", },),),).toBe(true,);
  });

  test("rejects templates scoped to a different world", () => {
    const scoped = template({ world: "somewhere-else", },);
    expect(templateMatchesWorld(scoped, input({ worldId: "world-1", worldName: "Home", },),),).toBe(false,);
  });
});

describe("buildEffects", () => {
  test("seeds one stat effect from rng when the template has none", () => {
    const effects = buildEffects(template(), ItemRarity.Common, ItemCategory.Weapon, () => 0,);
    expect(effects,).toEqual([{ kind: "stat_delta", stat: "strength", amount: 1, },],);
  });

  test("rng picks the affix stat and scales amount by rarity power", () => {
    const effects = buildEffects(template(), ItemRarity.Legendary, ItemCategory.Weapon, () => 0.99,);
    expect(effects,).toEqual([{ kind: "stat_delta", stat: "focus", amount: 5, },],);
  });

  test("clamps existing stat effects to the category budget and adds none", () => {
    const overbuilt = template({
      properties: { effects: [{ kind: "stat_delta", stat: "strength", amount: 99, },], },
    } as never,);

    const effects = buildEffects(overbuilt, ItemRarity.Common, ItemCategory.Weapon, () => 0,);
    expect(effects,).toEqual([{ kind: "stat_delta", stat: "strength", amount: 5, },],);
  });

  test("zero-budget categories yield no effects", () => {
    const effects = buildEffects(template(), ItemRarity.Common, ItemCategory.KeyItem, () => 0,);
    expect(effects,).toEqual([],);
  });
});

describe("clampDrift", () => {
  test("clamps multipliers to the cap, preserving sign, and drops non-numbers", () => {
    const out = clampDrift({
      keep: 1,
      drift: { statMultipliers: { strength: 9, agility: -9, focus: "loud", }, battleUses: 3, },
    }, 2,);

    expect(out.keep,).toBe(1,);
    expect(out.driftCap,).toBe(2,);
    expect(out.drift,).toEqual({ statMultipliers: { strength: 2, agility: -2, }, battleUses: 3, },);
  });

  test("missing or malformed drift only gains the cap", () => {
    expect(clampDrift({ a: 1, }, 0.5,),).toEqual({ a: 1, driftCap: 0.5, },);
    expect(clampDrift({ drift: "nope", }, 0.5,),).toEqual({ drift: "nope", driftCap: 0.5, },);
    expect(clampDrift({ drift: { statMultipliers: 7, }, }, 0.5,),).toEqual({
      drift: { statMultipliers: 7, },
      driftCap: 0.5,
    },);
  });
});
