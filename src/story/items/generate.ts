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
import { withTransaction, } from "../../db/transaction";
import { safeJsonParse, uid, } from "../../utils";
import { driftCapFor, validateItemPower, } from "./balance";
import { createDefinition, getDefinition, } from "./definitions";
import {
  buildEffects,
  clampDrift,
  createSeededRng,
  RARITY_PREFIXES,
  RARITY_VALUE_MULTIPLIER,
  templateMatchesWorld,
} from "./generation-rules";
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

  return withTransaction(state.db, async (trx,) => {
    const txState: ItemState = { db: trx, };
    const results: GeneratedItem[] = [];
    for (const definition of definitions) {
      let attempt = definition;
      for (let suffix = 1; suffix <= 50; suffix++) {
        try {
          const id = await createDefinition(txState, attempt,);
          results.push({ id, definition: attempt, },);
          break;
        } catch (error) {
          if (!(error instanceof DuplicateItemDefinitionError)) { throw error; }
          const existing = await getDefinition(txState, error.existingItemId, input.worldId,);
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
  },);
}
