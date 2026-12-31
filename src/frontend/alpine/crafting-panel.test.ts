// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { craftingPanelFactory, type CraftingPanelOptions, type CraftingRecipe, } from "./crafting-panel";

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

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function harness(confirmResult: boolean,) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init?: RequestInit,) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body,),) : null, },);
    if ((init?.method ?? "GET") === "GET") {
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
});
