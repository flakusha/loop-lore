// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Crafting panel (operator decision D9=b): recipes + attempt-first, reusing the
 * existing `/api/v1/worlds/:worldId/recipes` and `/api/v1/worlds/:worldId/craft`
 * routes. Destructive deletes are confirm-gated (D10=a); server guards stay
 * authoritative. `apiFetch`/`feFetch` throws on non-2xx with the server reason
 * as the error message, so no `res.ok` guards live here.
 */
import { getThrownErrorMessage, } from "../fe-fetch";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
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
        const res = await fetcher(`/api/v1/worlds/${this.worldId}/recipes`, { method: "GET", },);
        const body = (await safeResponseJson(res,)) as { recipes?: CraftingRecipe[] } | null;
        this.recipes = Array.isArray(body?.recipes,) ? body.recipes : [];
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.loadFailed",),);
      } finally {
        this.loading = false;
      }
    },

    async create() {
      if (this.busy || !this.draft.name.trim() || !this.draft.outputItemId.trim()) {
        this.error = t("rpg.crafting.nameAndOutputRequired",);
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        const materials = this.draft.materialItemId.trim()
          ? [{ itemId: this.draft.materialItemId.trim(), quantity: Number(this.draft.materialQuantity,) || 1, },]
          : [];

        await fetcher(`/api/v1/worlds/${this.worldId}/recipes`, {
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
        this.error = getThrownErrorMessage(error, t("rpg.crafting.createFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async remove(recipe: CraftingRecipe,) {
      if (!ask(t("rpg.crafting.confirmDelete", { name: recipe.name, },),)) { return; }
      this.busy = true;
      this.error = "";
      try {
        await fetcher(`/api/v1/worlds/${this.worldId}/recipes/${recipe.id}`, { method: "DELETE", },);
        await this.load();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.deleteFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async attempt(recipe: CraftingRecipe,) {
      if (!this.actorId.trim()) {
        this.error = t("rpg.crafting.actorIdRequired",);
        return;
      }

      this.busy = true;
      this.error = "";
      this.lastResult = null;
      try {
        const res = await fetcher(`/api/v1/worlds/${this.worldId}/craft`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ actorId: this.actorId.trim(), recipeId: recipe.id, },),
        },);

        this.lastResult = (await safeResponseJson(res,)) as CraftingAttemptResult;
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.craftFailed",),);
      } finally {
        this.busy = false;
      }
    },
  };
}

(globalThis as Record<string, unknown>).craftingPanelFactory = craftingPanelFactory;
