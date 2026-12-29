// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Crafting panel (operator decision D9=b): recipes + attempt-first, reusing the
 * existing `/api/worlds/:worldId/recipes` and `/api/worlds/:worldId/craft`
 * routes. Destructive deletes are confirm-gated (D10=a); server guards stay
 * authoritative.
 */
import { apiFetch, } from "./htmx";
import { jsonBody, safeResponseJson, } from "./json";

export interface CraftingRecipe {
  id: string;
  name: string;
  discipline: string;
  tier: number;
  levelRequired: number;
  outputItemId: string;
  outputQuantity: number;
  baseSuccessChance: number;
}

export interface CraftingAttemptResult {
  attemptId: string;
  status: string;
  quality: number;
  outputItemId: string | null;
  outputQuantity: number;
  recipeDiscovered: boolean;
}

export interface CraftingPanelOptions {
  worldId: string;
  fetcher?: typeof apiFetch;
  confirm?: (message: string,) => boolean;
}

export function craftingPanelFactory(opts: CraftingPanelOptions,) {
  const fetcher = opts.fetcher ?? apiFetch;
  const ask = opts.confirm ?? ((message: string,) => confirm(message,));
  return {
    worldId: opts.worldId,
    recipes: [] as CraftingRecipe[],
    loading: false,
    busy: false,
    error: "",
    actorId: "",
    lastResult: null as CraftingAttemptResult | null,
    draft: {
      name: "",
      discipline: "alchemy",
      tier: 1,
      levelRequired: 0,
      outputItemId: "",
      materialItemId: "",
      materialQuantity: 1,
    },

    async load() {
      this.loading = true;
      this.error = "";
      try {
        const res = await fetcher(`/api/worlds/${this.worldId}/recipes`, { method: "GET", },);
        if (!res.ok) { throw new Error(`Failed to load recipes (${res.status})`,); }
        const body = (await safeResponseJson(res,)) as { recipes?: CraftingRecipe[] } | null;
        this.recipes = Array.isArray(body?.recipes,) ? body.recipes : [];
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error,);
      } finally {
        this.loading = false;
      }
    },

    async create() {
      if (this.busy || !this.draft.name.trim() || !this.draft.outputItemId.trim()) {
        this.error = "Recipe name and output item are required.";
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        const materials = this.draft.materialItemId.trim()
          ? [{ itemId: this.draft.materialItemId.trim(), quantity: Number(this.draft.materialQuantity,) || 1, },]
          : [];

        const res = await fetcher(`/api/worlds/${this.worldId}/recipes`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.draft.name.trim(),
            discipline: this.draft.discipline,
            tier: Number(this.draft.tier,) || 1,
            levelRequired: Number(this.draft.levelRequired,) || 0,
            outputItemId: this.draft.outputItemId.trim(),
            materials,
          },),
        },);

        if (!res.ok) { throw new Error(`Failed to create recipe (${res.status})`,); }
        this.draft = {
          name: "",
          discipline: this.draft.discipline,
          tier: 1,
          levelRequired: 0,
          outputItemId: "",
          materialItemId: "",
          materialQuantity: 1,
        };

        await this.load();
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error,);
      } finally {
        this.busy = false;
      }
    },

    async remove(recipe: CraftingRecipe,) {
      if (!ask(`Delete recipe "${recipe.name}" and its material requirements?`,)) { return; }
      this.busy = true;
      this.error = "";
      try {
        const res = await fetcher(`/api/worlds/${this.worldId}/recipes/${recipe.id}`, { method: "DELETE", },);
        if (!res.ok) { throw new Error(`Failed to delete recipe (${res.status})`,); }
        await this.load();
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error,);
      } finally {
        this.busy = false;
      }
    },

    async attempt(recipe: CraftingRecipe,) {
      if (!this.actorId.trim()) {
        this.error = "Enter your actor ID to attempt a craft.";
        return;
      }

      this.busy = true;
      this.error = "";
      this.lastResult = null;
      try {
        const res = await fetcher(`/api/worlds/${this.worldId}/craft`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ actorId: this.actorId.trim(), recipeId: recipe.id, },),
        },);

        if (!res.ok) { throw new Error(`Craft failed (${res.status})`,); }
        this.lastResult = (await safeResponseJson(res,)) as CraftingAttemptResult;
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error,);
      } finally {
        this.busy = false;
      }
    },
  };
}

(globalThis as Record<string, unknown>).craftingPanelFactory = craftingPanelFactory;
