// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  craftingPanelFactory,
  type CraftingPanelOptions,
  type CraftingRecipe,
  type StationDef,
} from "./crafting-panel";

const RECIPE: CraftingRecipe = {
  id: "r1",
  name: "Herbal tonic",
  discipline: "alchemy",
  tier: 1,
  levelRequired: 0,
  outputItemId: "i2",
  outputQuantity: 1,
  baseSuccessChance: 0.8,
};

const STATION: StationDef = {
  id: "d1",
  name: "Anvil",
  description: null,
  stationType: "forge",
  tier: 1,
  maxDurability: 50,
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function harness(confirmResult: boolean,) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init?: RequestInit,) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body,),) : null, },);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/craft-attempts",)) {
      return new Response(
        JSON.stringify({ attempts: [{ id: "at1", recipeId: "r1", status: "success", quality: 7, },], },),
        { status: 200, },
      );
    }

    if (method === "GET" && url.includes("/recipe-discoveries",)) {
      return new Response(
        JSON.stringify({
          discoveries: [{ id: "dc1", recipeId: "r1", discoveryMethod: "recipe_book", masteryLevel: 1, },],
        },),
        { status: 200, },
      );
    }

    if (method === "GET" && url.endsWith("/instances",)) {
      return new Response(
        JSON.stringify({
          instances: [{ id: "si1", stationDefId: "d1", locationId: null, currentDurability: 50, isActive: true, },],
        },),
        { status: 200, },
      );
    }

    if (method === "GET" && url.includes("/crafting-stations",)) {
      return new Response(JSON.stringify({ stationDefs: [STATION,], },), { status: 200, },);
    }

    if (method === "GET" && url.endsWith("/recipes/r1",)) {
      return new Response(
        JSON.stringify({ ...RECIPE, materials: [{ itemId: "i1", quantity: 2, }, { itemId: "i3", quantity: 1, },], },),
        { status: 200, },
      );
    }

    if (method === "GET") {
      return new Response(JSON.stringify({ recipes: [RECIPE,], },), { status: 200, },);
    }

    if (String(init?.method,) === "POST" && url.endsWith("/craft",)) {
      return new Response(
        JSON.stringify({
          attemptId: "a1",
          status: "success",
          quality: 7,
          outputItemId: "i2",
          outputQuantity: 1,
          recipeDiscovered: false,
        },),
        { status: 200, },
      );
    }

    return new Response("{}", { status: 200, },);
  }) as CraftingPanelOptions["fetcher"];

  const confirm = () => confirmResult;
  const state = craftingPanelFactory({ worldId: "w1", fetcher, confirm, },);
  return { state, calls, };
}

describe("craftingPanelFactory", () => {
  test("loads recipes and attempts a craft through the existing routes", async () => {
    const { state, calls, } = harness(true,);
    await state.load();
    expect(state.recipes,).toEqual([RECIPE,],);
    expect(calls[0],).toEqual({ url: "/api/v1/worlds/w1/recipes", method: "GET", body: null, },);

    state.actorId = "a1";
    await state.attempt(RECIPE,);
    expect(calls[1]?.url,).toBe("/api/v1/worlds/w1/craft",);
    expect(calls[1]?.body,).toEqual({ actorId: "a1", recipeId: "r1", },);
    expect(state.lastResult?.status,).toBe("success",);
  });

  test("creates a recipe with required fields and optional materials", async () => {
    const { state, calls, } = harness(true,);
    state.draft.name = "  Herbal tonic  ";
    state.draft.outputItemId = "i2";
    state.draft.materialItemId = "i1";
    await state.create();
    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/recipes",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(calls[0]?.body,).toEqual({
      name: "Herbal tonic",
      discipline: "alchemy",
      tier: 1,
      levelRequired: 0,
      outputItemId: "i2",
      materials: [{ itemId: "i1", quantity: 1, },],
    },);

    expect(state.draft.name,).toBe("",);
  });

  test("confirm gate blocks recipe deletion until accepted", async () => {
    const denied = harness(false,);
    await denied.state.remove(RECIPE,);
    expect(denied.calls,).toEqual([],);

    const accepted = harness(true,);
    await accepted.state.remove(RECIPE,);
    expect(accepted.calls[0],).toEqual({
      url: "/api/v1/worlds/w1/recipes/r1",
      method: "DELETE",
      body: null,
    },);
  });

  test("selectRecipe loads one recipe and saveRecipe PUTs base then materials", async () => {
    const { state, calls, } = harness(true,);
    await state.selectRecipe(RECIPE,);
    expect(calls[0],).toEqual({ url: "/api/v1/worlds/w1/recipes/r1", method: "GET", body: null, },);
    expect(state.editingRecipeId,).toBe("r1",);
    expect(state.materialRows,).toEqual([{ itemId: "i1", quantity: 2, }, { itemId: "i3", quantity: 1, },],);
    state.materialRows.push({ itemId: "i4", quantity: 3, },);
    await state.saveRecipe();
    expect(calls[1]?.url,).toBe("/api/v1/worlds/w1/recipes/r1",);
    expect(calls[1]?.method,).toBe("PUT",);
    expect(calls[2]?.url,).toBe("/api/v1/worlds/w1/recipes/r1/materials",);
    expect(calls[2]?.method,).toBe("PUT",);
    expect(calls[2]?.body,).toEqual({
      materials: [{ itemId: "i1", quantity: 2, }, { itemId: "i3", quantity: 1, }, { itemId: "i4", quantity: 3, },],
    },);
  });

  test("attempt passes the chosen station instance", async () => {
    const { state, calls, } = harness(true,);
    state.actorId = "a1";
    state.stationInstanceId = "si9";
    await state.attempt(RECIPE,);
    expect(calls[0]?.body,).toEqual({ actorId: "a1", recipeId: "r1", stationInstanceId: "si9", },);
  });

  test("station defs list/create/edit/delete and instances list/place", async () => {
    const { state, calls, } = harness(true,);
    await state.loadStations();
    expect(state.stations,).toEqual([STATION,],);
    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/crafting-stations",);

    state.stationDraft = { name: " Kiln ", stationType: " furnace ", description: "", };
    await state.createStation();
    expect(calls[1]?.method,).toBe("POST",);
    expect(calls[1]?.body,).toEqual({ name: "Kiln", stationType: "furnace", },);

    calls.length = 0;
    state.selectStation(STATION,);
    state.stationDraft.name = "Old anvil";
    await state.saveStation();
    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/crafting-stations/d1",);
    expect(calls[0]?.method,).toBe("PUT",);

    calls.length = 0;
    await state.removeStation(STATION,);
    expect(calls[0]?.method,).toBe("DELETE",);

    calls.length = 0;
    await state.loadInstances("d1",);
    expect(state.instances[0]?.id,).toBe("si1",);
    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/crafting-stations/d1/instances",);

    calls.length = 0;
    state.instanceDraft.locationId = "loc-1";
    await state.placeInstance(STATION,);
    expect(calls[0]?.method,).toBe("POST",);
    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/crafting-stations/d1/instances",);
    expect(calls[0]?.body,).toEqual({ currentDurability: 50, locationId: "loc-1", },);
  });

  test("station delete is confirm-gated", async () => {
    const { state, calls, } = harness(false,);
    await state.removeStation(STATION,);
    expect(calls,).toEqual([],);
  });

  test("attempts list and discoveries list/record for the actor", async () => {
    const { state, calls, } = harness(true,);
    state.actorId = "a1";
    await state.loadAttempts();
    expect(state.attempts[0]?.id,).toBe("at1",);
    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/actors/a1/craft-attempts",);

    calls.length = 0;
    await state.loadDiscoveries();
    expect(state.discoveries[0]?.recipeId,).toBe("r1",);
    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/actors/a1/recipe-discoveries",);

    calls.length = 0;
    await state.recordDiscovery(RECIPE,);
    expect(calls[0]?.method,).toBe("POST",);
    expect(calls[0]?.url,).toBe("/api/v1/worlds/w1/actors/a1/recipe-discoveries",);
    expect(calls[0]?.body,).toEqual({ recipeId: "r1", method: "recipe_book", },);
  });
});
