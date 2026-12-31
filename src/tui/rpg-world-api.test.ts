// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for every rpg-world-api helper (stubbed fetch seam). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import {
  acceptTradeOffer,
  cancelTradeOffer,
  craftAttempt,
  createShadowNote,
  createWhiteNote,
  deleteShadowNote,
  deleteWhiteNote,
  getChatWorldId,
  getCraftingRecipe,
  getTradeBalance,
  getTradeHistory,
  listCraftingRecipes,
  listCraftingStations,
  listShadowNotes,
  listStationInstances,
  listTradeOffers,
  listWhiteNotes,
  resolveChatActorId,
  revealShadowNote,
  setFetch,
} from "./rpg-world-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

/** Stub a successful response while recording the exact request. */
function stub(data: unknown,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

describe("rpg-world-api crafting", () => {
  it("lists recipes under the world", async () => {
    stub({ recipes: [{ id: "r1", },], },);
    expect(await listCraftingRecipes({ worldId: "w/1", sessionToken: "tok", },),).toEqual({
      ok: true,
      data: [{ id: "r1", },],
    },);

    expect(calls[0]!.url,).toBe("http://localhost:3000/api/v1/worlds/w%2F1/recipes",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("gets one recipe", async () => {
    stub({ id: "r1", materials: [], },);
    await getCraftingRecipe({ worldId: "w1", recipeId: "r1", },);
    expect(calls[0]!.url,).toContain("/api/v1/worlds/w1/recipes/r1",);
  });

  it("attempts a craft with and without a station instance", async () => {
    stub({ status: "success", },);
    await craftAttempt({ worldId: "w1", actorId: "a1", recipeId: "r1", },);
    expect(calls[0]!.url,).toContain("/api/v1/worlds/w1/craft",);
    expect(calls[0]!.options.method,).toBe("POST",);
    expect(calls[0]!.options.body,).toEqual({ actorId: "a1", recipeId: "r1", },);
    await craftAttempt({ worldId: "w1", actorId: "a1", recipeId: "r1", stationInstanceId: "s1", },);
    expect(calls[1]!.options.body,).toEqual({ actorId: "a1", recipeId: "r1", stationInstanceId: "s1", },);
  });

  it("lists stations and station instances", async () => {
    stub({ stationDefs: [{ id: "d1", },], },);
    expect(await listCraftingStations({ worldId: "w1", },),).toEqual({ ok: true, data: [{ id: "d1", },], },);
    expect(calls[0]!.url,).toContain("/api/v1/worlds/w1/crafting-stations",);
    stub({ instances: [{ id: "i1", },], },);
    expect(await listStationInstances({ worldId: "w1", stationDefId: "d1", },),).toEqual({
      ok: true,
      data: [{ id: "i1", },],
    },);

    expect(calls[1]!.url,).toContain("/api/v1/worlds/w1/crafting-stations/d1/instances",);
  });
});

describe("rpg-world-api trade", () => {
  it("reads balance with actor query", async () => {
    stub({ actorId: "a1", balance: 42, },);
    await getTradeBalance({ worldId: "w1", actorId: "a1", },);
    expect(calls[0]!.url,).toContain("/api/v1/worlds/w1/trade/balance?actorId=a1",);
  });

  it("reads history and offers", async () => {
    stub({ history: [{ id: "t1", },], },);
    expect(await getTradeHistory({ worldId: "w1", actorId: "a1", limit: 5, },),).toEqual({
      ok: true,
      data: [{ id: "t1", },],
    },);

    expect(calls[0]!.url,).toContain("/trade/history?actorId=a1&limit=5",);
    stub({ offers: [{ id: "o1", },], },);
    expect(await listTradeOffers({ worldId: "w1", actorId: "a1", },),).toEqual({ ok: true, data: [{ id: "o1", },], },);
    expect(calls[1]!.url,).toContain("/trade/offers?actorId=a1",);
  });

  it("accepts and cancels offers with actor bodies", async () => {
    stub({ ok: true, },);
    await acceptTradeOffer({ worldId: "w1", offerId: "o1", actorId: "a1", },);
    expect(calls[0]!.url,).toContain("/trade/offers/o1/accept",);
    expect(calls[0]!.options.body,).toEqual({ actorId: "a1", },);
    await cancelTradeOffer({ worldId: "w1", offerId: "o1", actorId: "a2", },);
    expect(calls[1]!.url,).toContain("/trade/offers/o1/cancel",);
    expect(calls[1]!.options.body,).toEqual({ buyerActorId: "a2", },);
  });
});

describe("rpg-world-api gm notes", () => {
  it("lists, creates, deletes and reveals shadow notes on chat-scoped paths", async () => {
    stub({ items: [{ id: "n1", },], },);
    expect(await listShadowNotes({ chatId: "c1", },),).toEqual({ ok: true, data: [{ id: "n1", },], },);
    expect(calls[0]!.url,).toContain("/api/v1/chats/c1/shadow-notes",);
    stub({ id: "n2", },);
    await createShadowNote({ chatId: "c1", body: { type: "foreshadowing", content: "x", }, },);
    expect(calls[1]!.options.method,).toBe("POST",);
    expect(calls[1]!.options.body,).toEqual({ type: "foreshadowing", content: "x", },);
    stub(undefined,);
    await deleteShadowNote({ chatId: "c1", noteId: "n2", },);
    expect(calls[2]!.options.method,).toBe("DELETE",);
    expect(calls[2]!.url,).toContain("/shadow-notes/n2",);
    stub({ ok: true, },);
    await revealShadowNote({ chatId: "c1", noteId: "n2", },);
    expect(calls[3]!.url,).toContain("/shadow-notes/n2/reveal",);
    expect(calls[3]!.options.method,).toBe("POST",);
  });

  it("lists, creates and deletes whitenotes", async () => {
    stub({ items: [], },);
    await listWhiteNotes({ chatId: "c1", },);
    expect(calls[0]!.url,).toContain("/chats/c1/whitenotes",);
    stub({ id: "w9", },);
    await createWhiteNote({ chatId: "c1", body: { type: "tone", content: "y", }, },);
    expect(calls[1]!.options.method,).toBe("POST",);
    await deleteWhiteNote({ chatId: "c1", noteId: "w9", },);
    expect(calls[2]!.options.method,).toBe("DELETE",);
  });
});

describe("rpg-world-api chat resolution", () => {
  it("resolves world id and impersonated actor", async () => {
    stub({ world_id: "w9", },);
    expect(await getChatWorldId({ chatId: "c1", },),).toEqual({ ok: true, data: "w9", },);
    stub([{ actor_id: "a1", impersonate_actor_id: "a9", },],);
    expect(await resolveChatActorId({ chatId: "c1", },),).toEqual({ ok: true, data: "a9", },);
    expect(calls[1]!.url,).toContain("/chats/c1/participants",);
  });
});
