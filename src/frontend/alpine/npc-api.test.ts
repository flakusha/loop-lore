// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  fetchActorKarma,
  fetchFactionStanding,
  fetchNpcActors,
  fetchWorldFactions,
  NpcApiError,
  npcErrorKey,
  npcErrorStatus,
  type NpcFetcher,
} from "./npc-api";

function jsonFetcher(body: unknown, calls: string[],): NpcFetcher {
  return async (url,) => {
    calls.push(url,);
    return new Response(JSON.stringify(body,), {
      status: 200,
      headers: { "Content-Type": "application/json", },
    },);
  };
}

function throwingFetcher(status: number,): NpcFetcher {
  return async () => {
    throw Object.assign(new Error(`HTTP ${status}`,), { status, },);
  };
}

describe("npc-api real fetchers", () => {
  test("fetchNpcActors reads the real actor cast", async () => {
    const calls: string[] = [];
    const rows = await fetchNpcActors(jsonFetcher({
      data: [{ id: "a1", display_name: "Aria", actor_type: "npc", description: "Keeper", avatar_asset_id: null, },],
    }, calls,),);

    expect(calls,).toEqual(["/api/v1/actors?pageSize=200",],);
    expect(rows,).toHaveLength(1,);
    expect(rows[0]!.display_name,).toBe("Aria",);
  });

  test("fetchWorldFactions scopes the request to worldId", async () => {
    const calls: string[] = [];
    const rows = await fetchWorldFactions(
      "w 1",
      jsonFetcher({
        data: [{ id: "f1", world_id: "w 1", name: "Guild", description: "Traders", alignment: "neutral", },],
      }, calls,),
    );

    expect(calls,).toEqual(["/api/v1/worlds/w%201/factions",],);
    expect(rows[0]!.name,).toBe("Guild",);
  });

  test("fetchActorKarma propagates worldId and actorId", async () => {
    const calls: string[] = [];
    const profile = await fetchActorKarma(
      "w1",
      "a/1",
      jsonFetcher({
        data: { overall: 45, categories: { honor: 20, }, tier: "hero", },
      }, calls,),
    );

    expect(calls,).toEqual(["/api/v1/worlds/w1/actors/a%2F1/karma",],);
    expect(profile.overall,).toBe(45,);
    expect(profile.tier,).toBe("hero",);
  });

  test("fetchFactionStanding uses the tenant-guarded standing route", async () => {
    const calls: string[] = [];
    const standing = await fetchFactionStanding(
      "w1",
      "a1",
      "f1",
      jsonFetcher({
        data: { standing: 62, tier: "honored", },
      }, calls,),
    );

    expect(calls,).toEqual(["/api/v1/worlds/w1/actors/a1/factions/f1/standing",],);
    expect(standing,).toEqual({ standing: 62, tier: "honored", },);
  });

  test("apiFetch non-2xx throws carry status and map to distinct locale keys", async () => {
    const expected: Record<number, string> = {
      401: "errors.unauthorized",
      403: "errors.forbidden",
      404: "errors.notFound",
      500: "errors.loadFailed",
    };

    for (const [status, key,] of Object.entries(expected,)) {
      const code = Number(status,);
      await expect(fetchWorldFactions("w1", throwingFetcher(code,),),).rejects.toMatchObject({
        name: "NpcApiError",
        status: code,
      },);

      expect(npcErrorKey(code,),).toBe(key,);
    }

    expect(npcErrorStatus(new NpcApiError(403, "denied",),),).toBe(403,);
    expect(npcErrorStatus(new Error("offline",),),).toBeUndefined();
  });

  test("malformed JSON or missing data envelope fails closed", async () => {
    await expect(
      fetchActorKarma("w1", "a1", async () => new Response("not json", { status: 200, },),),
    ).rejects.toBeInstanceOf(NpcApiError,);

    await expect(
      fetchFactionStanding("w1", "a1", "f1", async () => new Response("{}", { status: 200, },),),
    ).rejects.toBeInstanceOf(NpcApiError,);
  });
});
