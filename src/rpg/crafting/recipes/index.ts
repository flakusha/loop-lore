// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Recipes Service
 *
 * CRUD for crafting recipes and their material requirements.
 * Recipes define what can be crafted, what materials are needed,
 * and the base crafting parameters.
 *
 * The concrete CRUD / update / materials logic lives in isolated dispatcher
 * modules (crud, update, materials, helpers) threaded with an explicit `db`
 * handle. `RecipesService` remains a class so its methods stay on the
 * prototype.
 */
import type { Kysely, } from "kysely";
import type { CraftingDiscipline, } from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import type { ListWindowOpts, } from "../../shared/rpg-service-utils";
import {
  createRecipe as createRecipeDispatch,
  deleteRecipe as deleteRecipeDispatch,
  getRecipe as getRecipeDispatch,
  listRecipes as listRecipesDispatch,
} from "./crud";
import { replaceMaterials as replaceMaterialsDispatch, } from "./materials";
import type {
  CreateRecipeMaterialOpts,
  CreateRecipeOpts,
  RecipeWithMaterials,
  UpdateRecipeOpts,
} from "./types";
import { updateRecipe as updateRecipeDispatch, } from "./update";

export type {
  CreateRecipeMaterialOpts,
  CreateRecipeOpts,
  RecipeMaterialRow,
  RecipeWithMaterials,
  UpdateRecipeOpts,
} from "./types";

/**
 * Recipes Service
 *
 * CRUD for crafting recipes and their material requirements.
 */
export class RecipesService {
  /**
   * @param db
   */
  constructor(private readonly db: Kysely<DB>,) {}

  /**
   * Create a recipe with materials in a single transaction.
   * @param opts
   * @returns the id of the new recipe
   */
  async createRecipe(opts: CreateRecipeOpts,): Promise<string> {
    return createRecipeDispatch(this.db, opts,);
  }

  /**
   * Get a recipe with all its materials.
   * @param recipeId
   * @param worldId - When given, the recipe must belong to that world.
   * @returns the recipe and its material lines, or null when no such recipe exists
   */
  async getRecipe(recipeId: string, worldId?: string,): Promise<RecipeWithMaterials | null> {
    return getRecipeDispatch(this.db, recipeId, worldId,);
  }

  /**
   * List all recipes for a world, optionally filtered by discipline.
   * @param worldId
   * @param opts
   * @param opts.discipline
   * @param opts.tier
   * @param opts.limit - Optional page size cap.
   * @param opts.offset - Optional row offset.
   * @returns the world's recipes with their materials, narrowed by any supplied filter
   */
  async listRecipes(
    worldId: string,
    opts?: { discipline?: CraftingDiscipline; tier?: number } & ListWindowOpts,
  ): Promise<RecipeWithMaterials[]> {
    return listRecipesDispatch(this.db, worldId, opts,);
  }

  /**
   * Update a recipe's base properties.
   * @param recipeId
   * @param opts
   * @param worldId - When given, the recipe must belong to that world.
   * @returns true when the recipe row was written
   */
  async updateRecipe(recipeId: string, opts: UpdateRecipeOpts, worldId?: string,): Promise<boolean> {
    return updateRecipeDispatch(this.db, recipeId, opts, worldId,);
  }

  /**
   * Delete a recipe and its materials (cascade handles materials).
   * @param recipeId
   * @param worldId - When given, the recipe must belong to that world.
   * @returns true when the recipe was deleted
   */
  async deleteRecipe(recipeId: string, worldId?: string,): Promise<boolean> {
    return deleteRecipeDispatch(this.db, recipeId, worldId,);
  }

  /**
   * Replace all materials for a recipe.
   * @param recipeId
   * @param materials
   * @param worldId - When given, the recipe must belong to that world.
   * @returns true when the materials were replaced, false when the recipe is not
   *   in the given world
   */
  async replaceMaterials(
    recipeId: string,
    materials: CreateRecipeMaterialOpts[],
    worldId?: string,
  ): Promise<boolean> {
    return replaceMaterialsDispatch(this.db, recipeId, materials, worldId,);
  }
}
