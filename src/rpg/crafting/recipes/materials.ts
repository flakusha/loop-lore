// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { recipeMaterialInsertRows, } from "./helpers";
import type { CreateRecipeMaterialOpts, } from "./types";

/**
 * Replace all materials for a recipe.
 * @param db
 * @param recipeId
 * @param materials
 * @param worldId - When given, the recipe must belong to that world; nothing is
 *   deleted or inserted otherwise.
 * @returns true when the materials were replaced, false when the recipe is not
 *   in the given world
 */
export async function replaceMaterials(
  db: Kysely<DB>,
  recipeId: string,
  materials: CreateRecipeMaterialOpts[],
  worldId?: string,
): Promise<boolean> {
  const now = new Date().toISOString();

  return db.transaction().execute(async (trx,) => {
    if (worldId !== undefined) {
      const owned = await trx
        .selectFrom("crafting_recipes",)
        .select("id",)
        .where("id", "=", recipeId,)
        .where("world_id", "=", worldId,)
        .executeTakeFirst();

      if (!owned) { return false; }
    }

    await trx
      .deleteFrom("crafting_recipe_materials",)
      .where("recipe_id", "=", recipeId,)
      .execute();

    if (materials.length > 0) {
      await trx
        .insertInto("crafting_recipe_materials",)
        .values(recipeMaterialInsertRows(recipeId, materials, now,),)
        .execute();
    }

    return true;
  },);
}
