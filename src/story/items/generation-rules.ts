// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Item generation rules — rarity tables, seeded RNG, world matching,
 * effect building, and drift clamping shared by the items generator.
 */
import type { ItemTemplate, } from "../../config/sections/items/types";
import type { ItemCategory, ItemRarity, } from "../../db/enums";
import { powerBudgetFor, } from "./balance";
import { parseItemEffects, } from "./effects";
import type { ItemEffect, } from "./effects";
import type { GenerateItemsInput, } from "./generate";

export const RARITY_PREFIXES: Record<ItemRarity, readonly string[]> = {
  common: ["Sturdy", "Plain", "Worn", "Simple",],
  uncommon: ["Fine", "Polished", "Keen", "True",],
  rare: ["Radiant", "Gilded", "Masterwork", "Bright",],
  epic: ["Runed", "Stormforged", "Oathbound", "Rune-etched",],
  legendary: ["Dragonscaled", "Kingsbane", "Starforged", "Widowmaker",],
  unique: ["One-of-a-Kind", "Solemn", "Unrepeatable",],
  artifact: ["Ancient", "Worldwoven", "First-Made",],
};

const RARITY_POWER: Record<ItemRarity, number> = {
  common: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  legendary: 5,
  unique: 5,
  artifact: 10,
};

export const RARITY_VALUE_MULTIPLIER: Record<ItemRarity, number> = {
  common: 1,
  uncommon: 1.5,
  rare: 2.5,
  epic: 4,
  legendary: 7,
  unique: 10,
  artifact: 15,
};

const AFFIX_STATS = ["strength", "agility", "vitality", "focus",] as const;

/**
 * FNV-1a hash + mulberry32. Deterministic for a given seed string; no clock
 * or `Math.random` input, so generation reproduces across processes.
 * @param seed
 * @returns a function yielding values in [0, 1)
 */
export function createSeededRng(seed: string,): () => number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i,);
    hash = Math.imul(hash, 0x01000193,);
  }

  let state = hash >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1,);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61,);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function templateMatchesWorld(template: ItemTemplate, input: GenerateItemsInput,): boolean {
  if (!template.world) { return true; }
  const restricted = template.world.toLowerCase();
  return restricted === input.worldId.toLowerCase() ||
    (input.worldName !== undefined && restricted === input.worldName.toLowerCase());
}

/** Clamp existing effects to the category budget, then add one seeded stat effect if room remains. */
export function buildEffects(
  template: ItemTemplate,
  rarity: ItemRarity,
  category: ItemCategory,
  rng: () => number,
): ItemEffect[] {
  const budget = powerBudgetFor(category,);
  let existing: ItemEffect[];
  try {
    existing = parseItemEffects(template.properties?.effects,);
  } catch {
    existing = [];
  }

  const effects = existing.slice(0, budget.maxEffectCount,);
  let spent = 0;
  for (const effect of effects) {
    if (effect.kind === "stat_delta") {
      const room = Math.max(0, budget.maxStatDelta - spent,);
      effect.amount = Math.sign(effect.amount,) * Math.min(Math.abs(effect.amount,), room,);
      spent += Math.abs(effect.amount,);
    }
    // ponytail: cloned effect objects are mutated in place; templates are config-owned and parseItemEffects returns fresh objects, so no caller state leaks.
  }

  const remaining = budget.maxStatDelta - spent;
  if (remaining > 0 && effects.length < budget.maxEffectCount) {
    const cap = Math.min(remaining, RARITY_POWER[rarity],);
    const amount = Math.max(1, Math.floor(rng() * cap,) + 1,);
    const stat = AFFIX_STATS[Math.floor(rng() * AFFIX_STATS.length,) % AFFIX_STATS.length] ?? "strength";
    effects.push({ kind: "stat_delta", stat, amount, },);
  }

  return effects;
}

/** Clamp any persisted template drift multipliers to the rarity/category drift cap. */
export function clampDrift(properties: Record<string, unknown>, cap: number,): Record<string, unknown> {
  const drift = properties.drift;
  if (typeof drift !== "object" || drift === null || Array.isArray(drift,)) {
    return { ...properties, driftCap: cap, };
  }

  const raw = drift as Record<string, unknown>;
  const multipliers = raw.statMultipliers;
  if (typeof multipliers !== "object" || multipliers === null || Array.isArray(multipliers,)) {
    return { ...properties, driftCap: cap, };
  }

  const clamped: Record<string, number> = {};
  for (const [stat, amount,] of Object.entries(multipliers as Record<string, unknown>,)) {
    if (typeof amount === "number" && Number.isFinite(amount,)) {
      clamped[stat] = Math.sign(amount,) * Math.min(Math.abs(amount,), cap,);
    }
  }

  return { ...properties, drift: { ...raw, statMultipliers: clamped, }, driftCap: cap, };
}
