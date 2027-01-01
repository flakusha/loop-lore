// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 437
// Cohesive crafting-station Alpine root; its form state and API actions share one DOM root.

/**
 * Crafting panel (operator decision D9=b): recipes + attempt-first, reusing the
 * existing `/api/v1/worlds/:worldId/recipes` and `/api/v1/worlds/:worldId/craft`
 * routes. Destructive deletes are confirm-gated (D10=a); server guards stay
 * authoritative. `apiFetch`/`feFetch` throws on non-2xx with the server reason
 * as the error message, so no `res.ok` guards live here.
 * Orders (5 ops) are deferred — see routes/crafting/orders.ts.
 */
import { getThrownErrorMessage, } from "../fe-fetch";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, safeResponseJson, } from "./json";

export interface CraftingMaterial {
  itemId: string;
  quantity: number;
  slotType?: string;
}

export interface CraftingRecipe {
  id: string;
  name: string;
  discipline: string;
  tier: number;
  levelRequired: number;
  outputItemId: string;
  outputQuantity: number;
  baseSuccessChance: number;
  materials?: CraftingMaterial[];
}

export interface CraftingAttemptResult {
  attemptId: string;
  status: string;
  quality: number;
  outputItemId: string | null;
  outputQuantity: number;
  recipeDiscovered: boolean;
}

export interface StationDef {
  id: string;
  name: string;
  description: string | null;
  stationType: string;
  tier: number;
  maxDurability: number;
}

export interface StationInstance {
  id: string;
  stationDefId: string;
  locationId: string | null;
  currentDurability: number;
  isActive: boolean;
}

export interface CraftAttemptRow {
  id: string;
  recipeId: string;
  status: string;
  quality: number;
  createdAt?: string;
}

export interface RecipeDiscoveryRow {
  id: string;
  recipeId: string;
  discoveryMethod: string;
  masteryLevel: number;
}

export interface CraftingPanelOptions {
  worldId: string;
  fetcher?: typeof apiFetch;
  confirm?: (message: string,) => boolean;
}

export function craftingPanelFactory(opts: CraftingPanelOptions,) {
  const fetcher = opts.fetcher ?? apiFetch;
  const ask = opts.confirm ?? ((message: string,) => confirm(message,));
  const base = `/api/v1/worlds/${opts.worldId}`;
  return {
    worldId: opts.worldId,
    recipes: [] as CraftingRecipe[],
    stations: [] as StationDef[],
    instances: [] as StationInstance[],
    attempts: [] as CraftAttemptRow[],
    discoveries: [] as RecipeDiscoveryRow[],
    loading: false,
    busy: false,
    error: "",
    actorId: "",
    stationInstanceId: "",
    editingRecipeId: "",
    editingStationId: "",
    selectedStationDefId: "",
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
    materialRows: [] as CraftingMaterial[],
    stationDraft: {
      name: "",
      stationType: "",
      description: "",
    },
    instanceDraft: {
      locationId: "",
    },

    async load() {
      this.loading = true;
      this.error = "";
      try {
        const res = await fetcher(`${base}/recipes`, { method: "GET", },);
        const body = (await safeResponseJson(res,)) as { recipes?: CraftingRecipe[] } | null;
        this.recipes = Array.isArray(body?.recipes,) ? body.recipes : [];
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.loadFailed",),);
      } finally {
        this.loading = false;
      }
    },

    async selectRecipe(recipe: CraftingRecipe,) {
      this.busy = true;
      this.error = "";
      try {
        const res = await fetcher(`${base}/recipes/${recipe.id}`, { method: "GET", },);
        const full = (await safeResponseJson(res,)) as CraftingRecipe | null;
        const row = full ?? recipe;
        this.editingRecipeId = row.id;
        this.draft = {
          name: row.name,
          discipline: row.discipline,
          tier: row.tier,
          levelRequired: row.levelRequired,
          outputItemId: row.outputItemId,
          materialItemId: "",
          materialQuantity: 1,
        };

        this.materialRows = (row.materials ?? []).map((m,) => ({
          itemId: m.itemId,
          quantity: m.quantity,
          ...(m.slotType ? { slotType: m.slotType, } : {}),
        }));

        if (this.materialRows.length === 0) { this.materialRows = [{ itemId: "", quantity: 1, },]; }
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.loadFailed",),);
      } finally {
        this.busy = false;
      }
    },

    addMaterialRow() {
      this.materialRows = [...this.materialRows, { itemId: "", quantity: 1, },];
    },

    removeMaterialRow(index: number,) {
      this.materialRows = this.materialRows.filter((_, i,) => i !== index);
    },

    async saveRecipe() {
      if (!this.editingRecipeId) {
        this.error = t("rpg.crafting.selectRecipeFirst",);
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        await fetcher(`${base}/recipes/${this.editingRecipeId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            discipline: this.draft.discipline,
            tier: Number(this.draft.tier,) || 1,
            levelRequired: Number(this.draft.levelRequired,) || 0,
            outputItemId: this.draft.outputItemId.trim(),
            outputQuantity: 1,
          },),
        },);

        const materials = this.materialRows
          .filter((m,) => m.itemId.trim())
          .map((m,) => ({
            itemId: m.itemId.trim(),
            quantity: Number(m.quantity,) || 1,
            ...(m.slotType ? { slotType: m.slotType, } : {}),
          }));

        await fetcher(`${base}/recipes/${this.editingRecipeId}/materials`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ materials, },),
        },);

        await this.load();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.saveFailed",),);
      } finally {
        this.busy = false;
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

        await fetcher(`${base}/recipes`, {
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
        await fetcher(`${base}/recipes/${recipe.id}`, { method: "DELETE", },);
        await this.load();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.deleteFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async attempt(recipe: CraftingRecipe, stationInstanceId?: string,) {
      if (!this.actorId.trim()) {
        this.error = t("rpg.crafting.actorIdRequired",);
        return;
      }

      this.busy = true;
      this.error = "";
      this.lastResult = null;
      try {
        const chosenStation = (stationInstanceId ?? this.stationInstanceId).trim();
        const res = await fetcher(`${base}/craft`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            actorId: this.actorId.trim(),
            recipeId: recipe.id,
            ...(chosenStation ? { stationInstanceId: chosenStation, } : {}),
          },),
        },);

        this.lastResult = (await safeResponseJson(res,)) as CraftingAttemptResult;
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.craftFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async loadStations() {
      this.busy = true;
      this.error = "";
      try {
        const res = await fetcher(`${base}/crafting-stations`, { method: "GET", },);
        const body = (await safeResponseJson(res,)) as { stationDefs?: StationDef[] } | null;
        this.stations = Array.isArray(body?.stationDefs,) ? body.stationDefs : [];
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.stationsLoadFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async createStation() {
      if (!this.stationDraft.name.trim() || !this.stationDraft.stationType.trim()) {
        this.error = t("rpg.crafting.stationNameAndTypeRequired",);
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        await fetcher(`${base}/crafting-stations`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.stationDraft.name.trim(),
            stationType: this.stationDraft.stationType.trim(),
            ...(this.stationDraft.description.trim() ? { description: this.stationDraft.description.trim(), } : {}),
          },),
        },);

        this.stationDraft = { name: "", stationType: "", description: "", };
        await this.loadStations();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.stationCreateFailed",),);
      } finally {
        this.busy = false;
      }
    },

    selectStation(station: StationDef,) {
      this.editingStationId = station.id;
      this.stationDraft = {
        name: station.name,
        stationType: station.stationType,
        description: station.description ?? "",
      };
    },

    async saveStation() {
      if (!this.editingStationId) {
        this.error = t("rpg.crafting.selectStationFirst",);
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        await fetcher(`${base}/crafting-stations/${this.editingStationId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.stationDraft.name.trim(),
            stationType: this.stationDraft.stationType.trim(),
            ...(this.stationDraft.description.trim() ? { description: this.stationDraft.description.trim(), } : {}),
          },),
        },);

        await this.loadStations();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.stationSaveFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async removeStation(station: StationDef,) {
      if (!ask(t("rpg.crafting.confirmDeleteStation", { name: station.name, },),)) { return; }
      this.busy = true;
      this.error = "";
      try {
        await fetcher(`${base}/crafting-stations/${station.id}`, { method: "DELETE", },);
        await this.loadStations();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.stationDeleteFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async loadInstances(stationDefId: string,) {
      this.selectedStationDefId = stationDefId;
      this.busy = true;
      this.error = "";
      try {
        const res = await fetcher(`${base}/crafting-stations/${stationDefId}/instances`, { method: "GET", },);
        const body = (await safeResponseJson(res,)) as { instances?: StationInstance[] } | null;
        this.instances = Array.isArray(body?.instances,) ? body.instances : [];
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.instancesLoadFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async placeInstance(station: StationDef,) {
      this.busy = true;
      this.error = "";
      try {
        await fetcher(`${base}/crafting-stations/${station.id}/instances`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            currentDurability: Number(station.maxDurability,) || 100,
            ...(this.instanceDraft.locationId.trim() ? { locationId: this.instanceDraft.locationId.trim(), } : {}),
            ...(this.actorId.trim() ? { ownerActorId: this.actorId.trim(), } : {}),
          },),
        },);

        await this.loadInstances(station.id,);
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.instancePlaceFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async loadAttempts() {
      if (!this.actorId.trim()) {
        this.error = t("rpg.crafting.actorIdRequired",);
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        const res = await fetcher(`${base}/actors/${this.actorId.trim()}/craft-attempts`, { method: "GET", },);
        const body = (await safeResponseJson(res,)) as { attempts?: CraftAttemptRow[] } | null;
        this.attempts = Array.isArray(body?.attempts,) ? body.attempts : [];
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.attemptsLoadFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async loadDiscoveries() {
      if (!this.actorId.trim()) {
        this.error = t("rpg.crafting.actorIdRequired",);
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        const res = await fetcher(`${base}/actors/${this.actorId.trim()}/recipe-discoveries`, { method: "GET", },);
        const body = (await safeResponseJson(res,)) as { discoveries?: RecipeDiscoveryRow[] } | null;
        this.discoveries = Array.isArray(body?.discoveries,) ? body.discoveries : [];
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.discoveriesLoadFailed",),);
      } finally {
        this.busy = false;
      }
    },

    async recordDiscovery(recipe: CraftingRecipe, method = "recipe_book",) {
      if (!this.actorId.trim()) {
        this.error = t("rpg.crafting.actorIdRequired",);
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        await fetcher(`${base}/actors/${this.actorId.trim()}/recipe-discoveries`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ recipeId: recipe.id, method, },),
        },);

        await this.loadDiscoveries();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("rpg.crafting.discoveryRecordFailed",),);
      } finally {
        this.busy = false;
      }
    },
  };
}

(globalThis as Record<string, unknown>).craftingPanelFactory = craftingPanelFactory;
