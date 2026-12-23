// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 310

/**
 * Items Service — Runtime item generation.
 *
 * Procedurally clones a template from the existing template set
 * (`ITEMS_DEFAULTS.templates`, the same set `seedItemTemplates` seeds at
 * startup) into a world-scoped definition. Selection, prefix affix, value
 * jitter, and the added stat effect are all derived from one seeded RNG, so
 * a given (seed, template pool) reproduces the same definition in
 * name/stats. Persisting the same seed twice is idempotent: the existing
 * row is returned instead of raising a duplicate.
 *
 * World scoping follows the seeding convention: a template with no `world`
 * restriction is cloned into the target world; a template restricted to
 * another world (by id or name) is rejected, never silently cloned.
 * Generated effects are clamped to the category power budget and drift
 * multipliers to the rarity/category drift cap (`balance.ts`).
 */
import { ITEMS_DEFAULTS, } from "../../config/sections/items";
import type { ItemTemplate, } from "../../config/sections/items/types";
import type { ItemCategory, ItemRarity, } from "../../db/enums";
import { safeJsonParse, uid, } from "../../utils";
import { driftCapFor, powerBudgetFor, validateItemPower, } from "./balance";
import { createDefinition, getDefinition, } from "./definitions";
import { parseItemEffects, } from "./effects";
import type { ItemEffect, } from "./effects";
import { DuplicateItemDefinitionError, } from "./types";
import type { ItemDefinition, ItemState, } from "./types";

/** Input for runtime item generation. */
export interface GenerateItemsInput {
  worldId: string;
  /** World display name, when known — used to honour `template.world` name restrictions. */
  worldName?: string;
  /** Template `id` (preferred) or exact name. Unknown ids are rejected. */
  templateId?: string;
  category?: ItemCategory;
  /** Overrides the template rarity (and its affix/value scaling). */
  rarity?: ItemRarity;
  /** Deterministic seed; generated via `uid()` when omitted and recorded on the row. */
  seed?: string;
  /** Number of definitions to generate, 1–20. Default 1. */
  count?: number;
}

/** Generation provenance stamped into `properties.generated`. */
export interface GeneratedItemMeta {
  templateId: string;
  seed: string;
  affixes: string[];
  rarity: ItemRarity;
}

/** One persisted generation result. */
export interface GeneratedItem {
  id: string;
  definition: ItemDefinition;
}

/** Raised when generation has no eligible template or a cap is breached. */
export class ItemGenerationError extends Error {
  constructor(message: string,) {
    super(message,);
    this.name = "ItemGenerationError";
  }
}

/** Raised when `templateId` matches no template in the pool. */
export class ItemTemplateNotFoundError extends ItemGenerationError {
  readonly templateId: string;

  constructor(templateId: string,) {
    super(`Item template not found: ${templateId}`,);
    this.name = "ItemTemplateNotFoundError";
    this.templateId = templateId;
  }
}

/** Raised when a world-restricted template is generated into another world. */
export class ItemTemplateWorldMismatchError extends ItemGenerationError {
  readonly templateId: string;

  constructor(templateId: string, worldId: string,) {
    super(`Item template ${templateId} is restricted to a different world (target: ${worldId})`,);
    this.name = "ItemTemplateWorldMismatchError";
    this.templateId = templateId;
  }
}

const RARITY_PREFIXES: Record<ItemRarity, readonly string[]> = {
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

const RARITY_VALUE_MULTIPLIER: Record<ItemRarity, number> = {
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

function templateMatchesWorld(template: ItemTemplate, input: GenerateItemsInput,): boolean {
  if (!template.world) { return true; }
  const restricted = template.world.toLowerCase();
  return restricted === input.worldId.toLowerCase() ||
    (input.worldName !== undefined && restricted === input.worldName.toLowerCase());
}

/** Clamp existing effects to the category budget, then add one seeded stat effect if room remains. */
function buildEffects(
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
function clampDrift(properties: Record<string, unknown>, cap: number,): Record<string, unknown> {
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

/**
 * Pure generation: build `count` definitions from the template pool.
 * Same input (pool order included) always yields the same definitions.
 * @param input
 * @param templates template pool; defaults to the built-in template set
 * @returns definitions scoped to `input.worldId`
 * @throws {ItemTemplateNotFoundError} when `templateId` matches nothing
 * @throws {ItemTemplateWorldMismatchError} when the named template belongs to another world
 * @throws {ItemGenerationError} when no template is eligible for the filters or a budget is breached
 */
export function generateItemDefinitions(
  input: GenerateItemsInput,
  templates: readonly ItemTemplate[] = ITEMS_DEFAULTS.templates,
): ItemDefinition[] {
  const count = input.count ?? 1;
  if (!Number.isInteger(count,) || count < 1 || count > 20) {
    throw new ItemGenerationError(`count must be an integer between 1 and 20, got ${count}`,);
  }

  const seed = input.seed ?? uid();
  const rng = createSeededRng(seed,);

  let pool: readonly ItemTemplate[];
  if (input.templateId !== undefined) {
    const explicitTemplate = templates.find((t,) => t.id === input.templateId || t.name === input.templateId);
    if (!explicitTemplate) { throw new ItemTemplateNotFoundError(input.templateId,); }
    if (!templateMatchesWorld(explicitTemplate, input,)) {
      throw new ItemTemplateWorldMismatchError(input.templateId, input.worldId,);
    }

    pool = [explicitTemplate,];
  } else {
    pool = templates.filter((t,) =>
      templateMatchesWorld(t, input,) &&
      (input.category === undefined || t.category === input.category) &&
      (input.rarity === undefined || (t.rarity ?? "common") === input.rarity)
    );

    if (pool.length === 0) {
      throw new ItemGenerationError(
        `No item template matches category=${input.category ?? "*"} rarity=${
          input.rarity ?? "*"
        } for world ${input.worldId}`,
      );
    }
  }

  const definitions: ItemDefinition[] = [];
  const usedNames = new Set<string>();
  for (let i = 0; i < count; i++) {
    const template = pool[Math.floor(rng() * pool.length,) % pool.length];
    if (!template) { throw new ItemGenerationError("No item template available for generation",); }

    const rarity = input.rarity ?? template.rarity ?? "common";
    const category = template.category;
    const prefixes = RARITY_PREFIXES[rarity];
    const affix = prefixes[Math.floor(rng() * prefixes.length,) % prefixes.length] ?? "Plain";

    let name = `${affix} ${template.name}`;
    if (usedNames.has(name,)) {
      let n = 2;
      while (usedNames.has(`${name} ${n}`,)) { n++; }
      name = `${name} ${n}`;
    }

    usedNames.add(name,);

    const baseProperties = { ...(template.properties ?? {}), };
    const effects = buildEffects(template, rarity, category, rng,);
    if (effects.length > 0) { baseProperties.effects = effects; }
    else { delete baseProperties.effects; }

    const cap = driftCapFor(rarity, category,);
    const properties = clampDrift(baseProperties, cap,);
    const meta: GeneratedItemMeta = {
      templateId: template.id ?? template.name,
      seed,
      affixes: [affix,],
      rarity,
    };

    properties.generated = meta;

    const templateRarity = template.rarity ?? "common";
    const valueMultiplier = RARITY_VALUE_MULTIPLIER[rarity] / RARITY_VALUE_MULTIPLIER[templateRarity];
    const definition: ItemDefinition = {
      worldId: input.worldId,
      name,
      description: template.description ?? "",
      category,
      rarity,
      stackable: template.stackable ?? false,
      maxStack: template.maxStack ?? 1,
      properties,
      value: Math.round((template.value ?? 0) * valueMultiplier * (0.9 + rng() * 0.2) * 100,) / 100,
      weight: template.weight ?? 0,
    };

    const power = validateItemPower(definition,);
    if (!power.ok) {
      throw new ItemGenerationError(`Generated item "${name}" exceeds ${power.field}: ${power.reason}`,);
    }

    definitions.push(definition,);
  }

  return definitions;
}

function isSameGeneration(existingProperties: unknown, def: ItemDefinition,): boolean {
  if (typeof existingProperties !== "object" || existingProperties === null) { return false; }
  const generated = (existingProperties as Record<string, unknown>).generated as GeneratedItemMeta | undefined;
  const mine = def.properties.generated as GeneratedItemMeta | undefined;
  return generated !== undefined && mine !== undefined &&
    generated.seed === mine.seed &&
    generated.templateId === mine.templateId &&
    generated.rarity === mine.rarity;
}

/**
 * Generate and persist definitions into the target world.
 * Re-running with the same seed returns the already-created rows.
 * @param state
 * @param input
 * @param templates template pool; defaults to the built-in template set
 * @returns persisted definitions with their row ids
 * @throws {ItemGenerationError} when the world does not exist or generation fails
 * @throws {DuplicateItemDefinitionError} when a different item already owns a generated name
 */
export async function generateAndPersistItems(
  state: ItemState,
  input: GenerateItemsInput,
  templates: readonly ItemTemplate[] = ITEMS_DEFAULTS.templates,
): Promise<GeneratedItem[]> {
  const world = await state.db
    .selectFrom("worlds",)
    .select(["id", "name",],)
    .where("id", "=", input.worldId,)
    .executeTakeFirst();

  if (!world) { throw new ItemGenerationError(`World not found: ${input.worldId}`,); }

  const definitions = generateItemDefinitions(
    { ...input, worldName: world.name, seed: input.seed ?? uid(), },
    templates,
  );

  const results: GeneratedItem[] = [];
  for (const definition of definitions) {
    let attempt = definition;
    for (let suffix = 1; suffix <= 50; suffix++) {
      try {
        const id = await createDefinition(state, attempt,);
        results.push({ id, definition: attempt, },);
        break;
      } catch (error) {
        if (!(error instanceof DuplicateItemDefinitionError)) { throw error; }
        const existing = await getDefinition(state, error.existingItemId, input.worldId,);
        const parsed = existing ? safeJsonParse(existing.properties,) : undefined;
        const existingProps = parsed?.ok ? parsed.value : undefined;

        if (existing && existing.name === attempt.name && isSameGeneration(existingProps, attempt,)) {
          results.push({ id: error.existingItemId, definition: attempt, },);
          break;
        }

        if (suffix === 50) { throw error; }
        attempt = { ...attempt, name: `${definition.name} ${suffix + 1}`, };
      }
    }
  }

  return results;
}
