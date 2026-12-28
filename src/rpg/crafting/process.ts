// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 415
// Cohesive crafting-process module; the definition-linked grant path (merged
// with its max_stack capping) raised the measured count to 407 code lines.

import type { Kysely, Selectable, } from "kysely";
import { triggerItemOutfitChange, } from "../../characters/services/wardrobe/item-trigger";
import { CraftingAttemptStatus, DiscoveryMethod, EquipState, } from "../../db/enums";
import type { ItemCategory, StackableState, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { CraftingRecipeMaterials, } from "../../db/schema-crafting";
import { withTransaction, } from "../../db/transaction";
import { stackHeadroom, } from "../../story/items/placement";
import { jsonParseOr, jsonStringifyOr, uid, } from "../../utils";
import { emitRecipeDiscovered, hasDiscovery, insertDiscovery, } from "./discovery";
import { CraftValidationError, } from "./errors";
import { craftXpForAttempt, LEVEL_XP, MAX_LEVEL, progressionBonuses, titleForLevel, } from "./professions";
import type { ProfessionBonuses, ProfessionXpResult, } from "./professions";
import type {
  CraftAttempt,
  CraftAttemptOpts,
  CraftResult,
  MaterialRecord,
  RecipeDiscovery,
  StationBonuses,
} from "./types";

export type {
  CraftAttempt,
  CraftAttemptOpts,
  CraftResult,
  MaterialRecord,
} from "./types";

export { CRAFT_XP_MIN, CRAFT_XP_PER_TIER, } from "./professions";

/**
 * Definition fields the grant needs, mirroring the relevant `items` columns.
 */
interface GrantDef {
  id: string;
  name: string;
  description: string | null;
  category: ItemCategory;
  value: number;
  weight: number;
  stackable: StackableState;
  max_stack: number | null;
}

/**
 * Grant a definition-keyed quantity into an actor's inventory, stacking only
 * onto rows already linked to the same definition (`actor_items.item_id`) and
 * only up to the definition's `max_stack` via `stackHeadroom`; overflow lands
 * in additional rows of at most `max_stack` each. `unique` definitions never
 * merge and a null/<= 0 cap is unlimited — the same semantics as
 * `transferItems`. Pre-073 loose rows (no `item_id`) are never merged.
 * @param trx
 * @param actorId
 * @param def the granting definition; `item_id` is the merge identity
 * @param qty
 */
async function grantActorItem(
  trx: Kysely<DB>,
  actorId: string,
  def: GrantDef,
  qty: number,
): Promise<void> {
  const maxStack = def.max_stack ?? 0;
  const existing = await trx.selectFrom("actor_items",)
    .select(["id", "quantity",],)
    .where("actor_id", "=", actorId,).where("item_id", "=", def.id,)
    .orderBy("created_at", "asc",)
    .executeTakeFirst();

  let toPlace = qty;
  if (existing) {
    const headroom = stackHeadroom(existing.quantity, maxStack, def.stackable,);
    const merged = Math.min(toPlace, headroom,);
    if (merged > 0) {
      await trx.updateTable("actor_items",)
        .set((eb,) => ({ quantity: eb("quantity", "+", merged,), }))
        .where("id", "=", existing.id,).execute();

      toPlace -= merged;
    }
  }

  while (toPlace > 0) {
    const rowQty = maxStack > 0 ? Math.min(toPlace, maxStack,) : toPlace;
    await trx.insertInto("actor_items",).values({
      id: uid(),
      actor_id: actorId,
      item_id: def.id,
      name: def.name,
      description: def.description,
      item_type: def.category,
      quantity: rowQty,
      value: def.value,
      weight: def.weight,
      equipped: EquipState.Unequipped,
    },).execute();

    toPlace -= rowQty;
  }
}

/**
 * Map a crafting_attempts row to CraftAttempt.
 * @param r
 * @param r.id
 * @param r.actor_id
 * @param r.world_id
 * @param r.recipe_id
 * @param r.station_instance_id
 * @param r.materials_used
 * @param r.status
 * @param r.quality_achieved
 * @param r.output_item_id
 * @param r.output_quantity
 * @param r.experience_gained
 * @param r.skill_increase
 * @param r.bonus_effects
 * @param r.created_at
 */
function toCraftAttempt(r: {
  id: string;
  actor_id: string;
  world_id: string;
  recipe_id: string;
  station_instance_id: string | null;
  materials_used: string;
  status: CraftingAttemptStatus;
  quality_achieved: number;
  output_item_id: string | null;
  output_quantity: number;
  experience_gained: number;
  skill_increase: number;
  bonus_effects: string;
  created_at: string;
},): CraftAttempt {
  return {
    id: r.id,
    actorId: r.actor_id,
    worldId: r.world_id,
    recipeId: r.recipe_id,
    stationInstanceId: r.station_instance_id,
    materialsUsed: jsonParseOr<MaterialRecord[]>(r.materials_used, [],),
    status: r.status,
    qualityAchieved: r.quality_achieved,
    outputItemId: r.output_item_id,
    outputQuantity: r.output_quantity,
    experienceGained: r.experience_gained,
    skillIncrease: r.skill_increase,
    bonusEffects: r.bonus_effects,
    createdAt: r.created_at,
  };
}

/**
 * Consume each recipe material from the actor's inventory inside the craft
 * transaction, deleting rows that reach zero.
 * @param trx the craft transaction every read and write must join
 * @param actorId whose inventory the materials are drawn from
 * @param matRows the recipe's material lines to satisfy
 * @param defMap item id to inventory name lookup
 * @throws {CraftValidationError} when an item definition or the stocked quantity is missing
 * @returns what was taken, one record per material line
 */
async function consumeRecipeMaterials(
  trx: Kysely<DB>,
  actorId: string,
  matRows: Selectable<CraftingRecipeMaterials>[],
  defMap: Map<string, { name: string }>,
): Promise<MaterialRecord[]> {
  const consumed: MaterialRecord[] = [];
  for (const mat of matRows) {
    const def = defMap.get(mat.item_id,);
    if (!def) { throw new CraftValidationError(`Item not found: ${mat.item_id}`, 404,); }
    const ai = await trx.selectFrom("actor_items",)
      .select(["id", "quantity",],)
      .where("actor_id", "=", actorId,).where("name", "=", def.name,)
      .executeTakeFirst();

    if (!ai || ai.quantity < mat.quantity) {
      throw new CraftValidationError(`Insufficient ${def.name}: need ${mat.quantity}`, 400,);
    }

    const rem = ai.quantity - mat.quantity;
    if (rem === 0) {
      await triggerItemOutfitChange(trx, actorId, ai.id,);
      await trx.deleteFrom("actor_items",).where("id", "=", ai.id,).execute();
    } else {
      await trx.updateTable("actor_items",).set({ quantity: rem, },)
        .where("id", "=", ai.id,).execute();
    }

    consumed.push({ itemId: mat.item_id, quantity: mat.quantity, },);
  }

  return consumed;
}

/**
 * EPIC-036 discovery gate: a recipe not flagged `discovered_by_default` must
 * be discovered first; an experimentation attempt bypasses the gate.
 * @param db handle used for the discovery lookup
 * @param opts the attempt being gated
 * @param recipe row whose `discovered_by_default` flag decides the gate
 * @returns true when this attempt experiments on an undiscovered recipe
 * @throws {CraftValidationError} when the recipe is undiscovered and not an experiment
 */
async function requireDiscovery(
  db: Kysely<DB>,
  opts: CraftAttemptOpts,
  recipe: { discovered_by_default: number },
): Promise<boolean> {
  if (recipe.discovered_by_default === 1) { return false; }
  const known = await hasDiscovery(db, opts.actorId, opts.recipeId,);
  if (known || opts.experiment === true) { return !known; }
  throw new CraftValidationError(`Recipe discovery required: ${opts.recipeId}`, 400,);
}

/**
 * Record an experimentation discovery inside the craft transaction: only on
 * a successful roll; unique on (actor, recipe) makes it idempotent.
 * @param trx the craft transaction the discovery is written into
 * @param opts the attempt whose recipe is being recorded
 * @param success whether the roll succeeded
 * @returns the new discovery row, or null on a failed roll or an already-known recipe
 */
async function recordExperimentation(
  trx: Kysely<DB>,
  opts: CraftAttemptOpts,
  success: boolean,
): Promise<RecipeDiscovery | null> {
  if (!success) { return null; }
  return insertDiscovery(trx, {
    actorId: opts.actorId,
    worldId: opts.worldId,
    recipeId: opts.recipeId,
    method: DiscoveryMethod.Experimentation,
  },);
}

/** Crafting process — attempt, consume materials, roll, produce output. */
export class CraftingProcessService {
  private readonly db: Kysely<DB>;
  /**
   * @param db
   */
  constructor(db: Kysely<DB>,) {
    this.db = db;
  }
  /**
   * @param opts
   * @throws {CraftValidationError} When the recipe, materials, or station are missing/invalid.
   * @returns the recorded attempt, its quality and output, plus any recipe discovered by experimenting
   */
  async attemptCraft(opts: CraftAttemptOpts,): Promise<CraftResult> {
    const recipe = await this.db.selectFrom("crafting_recipes",).selectAll()
      .where("id", "=", opts.recipeId,).where("world_id", "=", opts.worldId,)
      .executeTakeFirst();

    if (!recipe) { throw new CraftValidationError(`Recipe not found: ${opts.recipeId}`, 404,); }

    // EPIC-036 discovery gate (see requireDiscovery).
    const experimentingUndiscovered = await requireDiscovery(this.db, opts, recipe,);

    const matRows = await this.db.selectFrom("crafting_recipe_materials",)
      .selectAll().where("recipe_id", "=", opts.recipeId,).execute();

    const itemIds: string[] = Array.from(matRows, m => m.item_id,);
    const defs = itemIds.length > 0
      ? await this.db.selectFrom("items",).selectAll()
        .where("id", "in", itemIds,)
        .where("world_id", "=", opts.worldId,)
        // Pending definitions cannot be consumed as crafting materials.
        .where("approved_at", "is not", null,)
        .execute()
      : [];

    const defMap = new Map<string, GrantDef>();

    for (const d of defs) {
      defMap.set(d.id, {
        id: d.id,
        name: d.name,
        description: d.description,
        category: d.category,
        value: d.value,
        weight: d.weight,
        stackable: d.stackable,
        max_stack: d.max_stack,
      },);
    }

    // Validate station if required
    let station: StationBonuses | null = null;
    if (recipe.station_type_required) {
      if (!opts.stationInstanceId) {
        throw new CraftValidationError("Station required but none provided", 400,);
      }

      const si = await this.db.selectFrom("crafting_station_instances",)
        .innerJoin("crafting_station_defs", "crafting_station_defs.id", "crafting_station_instances.station_def_id",)
        .select([
          "crafting_station_defs.success_bonus",
          "crafting_station_defs.quality_bonus",
          "crafting_station_defs.material_saving_chance",
          "crafting_station_defs.station_type",
          "crafting_station_instances.is_active",
        ],).where("crafting_station_instances.id", "=", opts.stationInstanceId,)
        .where("crafting_station_instances.world_id", "=", opts.worldId,)
        .executeTakeFirst();

      if (!si) { throw new CraftValidationError(`Station not found: ${opts.stationInstanceId}`, 404,); }
      if (si.is_active !== 1) { throw new CraftValidationError("Station is not active", 400,); }
      if (si.station_type !== recipe.station_type_required) {
        throw new CraftValidationError(`Station type mismatch: need ${recipe.station_type_required}`, 400,);
      }

      station = {
        successBonus: si.success_bonus,
        qualityBonus: si.quality_bonus,
        materialSavingChance: si.material_saving_chance,
      };
    }

    // Profession bonuses (TASK-professions-service-routes): the actor's
    // profession level in the recipe's discipline modulates success, the
    // quality ceiling and material saving, mirroring the station bonuses.
    // Scoped by world_id — the unique index is (actor_id, world_id,
    // discipline), so a sibling row in another world must not leak bonuses.
    // No profession row → no bonus (the zero ladder is applied only when a
    // row exists, so un-disciplined actors are untouched).
    const profRow = await this.db.selectFrom("professions",).selectAll()
      .where("actor_id", "=", opts.actorId,)
      .where("world_id", "=", opts.worldId,)
      .where("discipline", "=", recipe.discipline,)
      .executeTakeFirst();

    const prof: ProfessionBonuses | null = profRow ? progressionBonuses(profRow.level,) : null;

    // Transactional (ambient-safe): reuses the caller's transaction when
    // this service is constructed on a trx (fulfillOrder) instead of
    // throwing on a nested .transaction().
    const outcome = await withTransaction(this.db, async (trx,) => {
      const consumed = await consumeRecipeMaterials(trx, opts.actorId, matRows, defMap,);

      // Roll success
      const chance = Math.min(
        1,
        recipe.base_success_chance + (station?.successBonus ?? 0) +
          (prof?.success ?? 0),
      );

      const success = Math.random() < chance;
      let status: CraftingAttemptStatus = CraftingAttemptStatus.Failure;
      let quality = 0;
      let outputItemId: string | null = null;
      let outputQuantity = 0;
      const saved: MaterialRecord[] = [];
      if (success) {
        const maxQ = recipe.base_quality_max + (station?.qualityBonus ?? 0) + (prof?.quality ?? 0);
        quality = Math.floor(Math.random() * (maxQ - recipe.base_quality_min + 1),) +
          recipe.base_quality_min;

        status = quality >= recipe.perfect_threshold
          ? CraftingAttemptStatus.CriticalSuccess
          : CraftingAttemptStatus.Success;

        const outDef = await trx.selectFrom("items",).selectAll()
          .where("id", "=", recipe.output_item_id,).where("world_id", "=", opts.worldId,)
          .executeTakeFirst();

        if (outDef) {
          outputItemId = outDef.id;
          outputQuantity = recipe.output_quantity;
          // Grants match loot writeback semantics: a pending definition
          // (`approved_at IS NULL`) still grants — approval gates live on
          // definition-creation surfaces only, never on grants.
          await grantActorItem(trx, opts.actorId, outDef, outputQuantity,);
        }
      } else {
        const saveChance = Math.min(1, (station?.materialSavingChance ?? 0) + (prof?.materialSaving ?? 0),);
        for (const mat of matRows) {
          if (Math.random() >= saveChance) {
            continue;
          }

          const sq = Math.floor(mat.quantity / 2,);
          if (sq > 0) {
            saved.push({ itemId: mat.item_id, quantity: sq, },);
            await grantActorItem(trx, opts.actorId, defMap.get(mat.item_id,)!, sq,);
          }
        }
      }

      const attemptId = uid();
      // XP-on-craft (TASK-professions-frontend crafting integration): the
      // matching-discipline profession levels in the same trx as the attempt.
      // No profession row, or a zero award, skips quietly.
      let professionXp: ProfessionXpResult | null = null;
      if (profRow) {
        const award = craftXpForAttempt(recipe.tier, success,);
        if (award > 0) {
          const gained = profRow.experience + award;
          const newLevel = Math.min(MAX_LEVEL, 1 + Math.floor(gained / LEVEL_XP,),);
          await trx.updateTable("professions",)
            .set({
              experience: gained,
              level: newLevel,
              title: titleForLevel(newLevel,),
              updated_at: new Date().toISOString(),
            },)
            .where("id", "=", profRow.id,).execute();

          professionXp = {
            professionId: profRow.id,
            xpGained: award,
            totalExperience: gained,
            newLevel,
            newTitle: titleForLevel(newLevel,),
            leveledUp: newLevel > profRow.level,
            titleChanged: titleForLevel(newLevel,) !== profRow.title,
          };
        }
      }

      await trx.insertInto("crafting_attempts",).values({
        id: attemptId,
        actor_id: opts.actorId,
        world_id: opts.worldId,
        recipe_id: opts.recipeId,
        station_instance_id: opts.stationInstanceId ?? null,
        materials_used: jsonStringifyOr(consumed,),
        status,
        quality_achieved: quality,
        output_item_id: outputItemId,
        output_quantity: outputQuantity,
        experience_gained: professionXp?.xpGained ?? 0,
        skill_increase: 0,
        bonus_effects: jsonStringifyOr(prof ? { profession: prof, } : {},),
        duration_ms: 0,
        created_at: new Date().toISOString(),
      },).execute();

      // Experimentation success records the discovery in the same trx as the
      // attempt (unique on actor+recipe keeps knowledge single-row).
      const discovered = experimentingUndiscovered
        ? await recordExperimentation(trx, opts, success,)
        : null;

      const result: CraftResult = {
        attemptId,
        status,
        quality,
        outputItemId,
        outputQuantity,
        materialsConsumed: consumed,
        materialsSaved: saved,
        recipeDiscovered: discovered !== null,
        ...(prof ? { professionBonuses: prof, } : {}),
        ...(professionXp ? { professionXp, } : {}),
      };

      return { result, discoveredRecipe: discovered, };
    },);

    if (outcome.discoveredRecipe !== null) {
      // Post-commit: fan the contract event out to plugin handlers.
      await emitRecipeDiscovered({
        actorId: opts.actorId,
        worldId: opts.worldId,
        recipeId: opts.recipeId,
        method: DiscoveryMethod.Experimentation,
        discoveredAt: outcome.discoveredRecipe.discoveredAt,
      },);
    }

    return outcome.result;
  }

  /**
   * @param id
   * @returns the attempt row, or null when no such attempt exists
   */
  async getAttempt(id: string,): Promise<CraftAttempt | null> {
    const r = await this.db.selectFrom("crafting_attempts",).selectAll()
      .where("id", "=", id,).executeTakeFirst();

    return r ? toCraftAttempt(r,) : null;
  }
  /**
   * @param actorId
   * @param worldId
   * @returns the actor's attempts in that world, newest first
   */
  async listAttempts(actorId: string, worldId: string,): Promise<CraftAttempt[]> {
    const rows = await this.db.selectFrom("crafting_attempts",).selectAll()
      .where("actor_id", "=", actorId,).where("world_id", "=", worldId,)
      .orderBy("created_at", "desc",).execute();

    return Array.from(rows, r => toCraftAttempt(r,),);
  }
}
