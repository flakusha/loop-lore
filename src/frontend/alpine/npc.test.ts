// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { NpcData, NpcFaction, NpcKarma, StandingTier, } from "./chat-types/npc";
import { t, } from "./i18n";
import { type NpcFetcher, } from "./npc-api";
import "./npc";

/** Minimal view of the Alpine state object this suite drives. */
interface NpcState {
  npcs: NpcData[];
  factions: NpcFaction[];
  karma: NpcKarma | null;
  selectedNpcId: string | null;
  selectedFactionId: string | null;
  npcKarmaActorId: string | null;
  npcsError: string;
  factionsError: string;
  karmaError: string;
  loadingNpcs: boolean;
  loadingFactions: boolean;
  loadingKarma: boolean;
  standingTiers: StandingTier[];
  karmaActorId: string | null;
  filteredNpcs: NpcData[];
  init(): void;
  loadNpcs(): Promise<void>;
  loadFactions(): Promise<void>;
  loadKarma(): Promise<void>;
  loadFactionStanding(factionId: string,): Promise<void>;
  selectNpc(id: string,): void;
  selectFaction(id: string,): void;
  selectKarmaActor(id: string,): void;
}

const factory = globalThis.npcManagementState as (opts?: unknown,) => NpcState;

function makeState(fetcher: NpcFetcher, worldId = "w1",): NpcState {
  return factory({ fetcher, worldId, },);
}

interface RouterOpts {
  fail?: { urlPart: string; status: number };
}

function routerFetcher(opts: RouterOpts = {},): { fetcher: NpcFetcher; calls: string[] } {
  const calls: string[] = [];
  const fetcher: NpcFetcher = async (url,) => {
    calls.push(url,);
    if (opts.fail && url.includes(opts.fail.urlPart,)) {
      throw Object.assign(new Error(`HTTP ${opts.fail.status}`,), { status: opts.fail.status, },);
    }

    let body: unknown = {};
    if (url.startsWith("/api/v1/actors?",)) {
      body = {
        data: [
          { id: "a1", display_name: "Aria", actor_type: "npc", description: "Keeper", avatar_asset_id: null, },
          { id: "a2", display_name: "Borin", actor_type: "merchant", description: null, avatar_asset_id: null, },
        ],
      };
    } else if (url.endsWith("/factions",)) {
      body = {
        data: [
          { id: "f1", world_id: "w1", name: "Guild", description: "Traders", alignment: "neutral", },
        ],
      };
    } else if (url.endsWith("/npc-states",)) {
      body = {
        data: [
          {
            id: "ns1",
            actor_id: "a1",
            world_id: "w1",
            location_id: "loc-tavern",
            health: 80,
            mental_state: "calm",
            knowledge: "{}",
            relationships: "{}",
            inventory: JSON.stringify([{ id: "i1", name: "Torch", category: "tool", quantity: 2, },],),
            schedule: JSON.stringify({ movementPattern: "patrol", targetLocationId: "loc-market", },),
            created_at: "t0",
            updated_at: "t0",
          },
        ],
      };
    } else if (url.endsWith("/members",)) {
      body = {
        data: [
          { id: "m1", actorId: "a1", name: "Aria", role: "leader", joinedAt: "t0", },
        ],
      };
    } else if (url.endsWith("/karma",)) {
      body = { data: { overall: 45, categories: { honor: 20, mercy: -10, }, tier: "hero", }, };
    } else if (url.endsWith("/standing",)) {
      body = { data: { standing: 62, tier: "honored", }, };
    }

    return new Response(JSON.stringify(body,), { status: 200, },);
  };

  return { fetcher, calls, };
}

describe("npcManagementState real data", () => {
  test("loads viewer, factions, karma and tenant-scoped standing without mock data", async () => {
    const { fetcher, calls, } = routerFetcher();
    const state = makeState(fetcher,);
    state.init();
    await Promise.all([state.loadNpcs(), state.loadFactions(), state.loadKarma(),],);

    expect(calls,).toContain("/api/v1/actors?pageSize=200",);
    expect(calls,).toContain("/api/v1/worlds/w1/npc-states",);
    expect(calls,).toContain("/api/v1/worlds/w1/factions",);
    expect(calls,).toContain("/api/v1/worlds/w1/factions/f1/members",);
    expect(calls,).toContain("/api/v1/worlds/w1/actors/a1/karma",);
    expect(calls,).toContain("/api/v1/worlds/w1/actors/a1/factions/f1/standing",);

    expect(state.npcs.map((n,) => n.name),).toEqual(["Aria", "Borin",],);
    expect(state.npcs[0]!.description,).toBe("Keeper",);

    const aria = state.npcs.find((n,) => n.id === "a1")!;
    expect(aria.location,).toBe("loc-tavern",);
    expect(aria.stats,).toEqual([{ name: "health", value: 80, },],);
    expect(aria.inventory,).toEqual([{ id: "i1", name: "Torch", category: "tool", quantity: 2, },],);
    expect(aria.schedule,).toEqual([
      { startTime: "", endTime: "", activity: "patrol", location: "loc-market", },
    ],);

    expect(aria.factionId,).toBe("f1",);
    const borin = state.npcs.find((n,) => n.id === "a2")!;
    expect(borin.location,).toBe("",);
    expect(borin.stats,).toEqual([],);
    expect(borin.inventory,).toEqual([],);
    expect(borin.schedule,).toEqual([],);
    expect(borin.factionId,).toBeNull();
    expect(state.factions[0]!.members,).toEqual([{ id: "a1", name: "Aria", role: "leader", },],);
    expect(state.factions[0]!.benefits,).toEqual([],);
    expect(state.factions[0]!.quests,).toEqual([],);
    expect(state.factions[0]!.standing,).toBe(62,);
    expect(state.factions[0]!.tier,).toBe("honored",);
    expect(state.karma,).toEqual({
      overall: 45,
      categories: [
        { name: "honor", value: 20, label: "Neutral", },
        { name: "mercy", value: -10, label: "Dubious", },
      ],
      titles: ["hero",],
    },);

    expect(state.standingTiers.length,).toBe(8,);
    expect(state.npcsError,).toBe("",);
    expect(state.factionsError,).toBe("",);
    expect(state.karmaError,).toBe("",);
  });

  test("401/403/404/500 surface distinct localized errors", async () => {
    const cases: Record<number, string> = {
      401: "errors.unauthorized",
      403: "errors.forbidden",
      404: "errors.notFound",
      500: "errors.loadFailed",
    };

    const saved = globalThis.__localeStrings;
    globalThis.__localeStrings = {
      errors: {
        unauthorized: "Sign in first",
        forbidden: "No access",
        notFound: "Missing",
        loadFailed: "Load failed",
      },
    } as never;

    try {
      for (const [status, expected,] of Object.entries(cases,)) {
        const { fetcher, } = routerFetcher({ fail: { urlPart: "/factions", status: Number(status,), }, },);
        const state = makeState(fetcher,);
        await state.loadFactions();
        expect(state.factionsError,).toBe(t(expected,),);
        expect(state.factions,).toEqual([],);
        expect(state.loadingFactions,).toBe(false,);
      }

      const { fetcher, } = routerFetcher({ fail: { urlPart: "/karma", status: 403, }, },);
      const state = makeState(fetcher,);
      state.npcKarmaActorId = "a1";
      await state.loadKarma();
      expect(state.karmaError,).toBe("No access",);
      expect(state.karma,).toBeNull();

      const npcFail = routerFetcher({ fail: { urlPart: "/npc-states", status: 404, }, },);
      const npcState = makeState(npcFail.fetcher,);
      await npcState.loadNpcs();
      expect(npcState.npcs,).toEqual([],);
      expect(npcState.npcsError,).toBe("Missing",);

      const memberFail = routerFetcher({ fail: { urlPart: "/members", status: 403, }, },);
      const memberState = makeState(memberFail.fetcher,);
      await memberState.loadFactions();
      expect(memberState.factions,).toEqual([],);
      expect(memberState.factionsError,).toBe("No access",);
      expect(memberState.loadingFactions,).toBe(false,);
    } finally {
      globalThis.__localeStrings = saved;
    }
  });

  test("cross-world faction standing 404 keeps faction rows and reports localized error", async () => {
    const { fetcher, } = routerFetcher({ fail: { urlPart: "/standing", status: 404, }, },);
    const state = makeState(fetcher, "world-42",);
    state.npcKarmaActorId = "a1";
    await state.loadFactions();
    expect(state.factions,).toHaveLength(1,);
    expect(state.factionsError,).toBe(t("errors.notFound",),);
  });

  test("selected actor changes karma and standing actorId propagation", async () => {
    const { fetcher, calls, } = routerFetcher();
    const state = makeState(fetcher,);
    await state.loadNpcs();
    await state.loadFactions();
    calls.length = 0;
    state.selectNpc("a2",);
    await state.loadKarma();
    expect(calls,).toContain("/api/v1/worlds/w1/actors/a2/karma",);
    expect(calls,).toContain("/api/v1/worlds/w1/actors/a2/factions/f1/standing",);
    expect(state.karmaActorId,).toBe("a2",);
    expect(state.filteredNpcs,).toHaveLength(2,);
  });

  test("missing world context fails closed with localized error", async () => {
    const { fetcher, calls, } = routerFetcher();
    const state = makeState(fetcher, "",);
    await state.loadFactions();
    await state.loadKarma();
    expect(calls,).toEqual([],);
    expect(state.factionsError,).toBe(t("errors.notFound",),);
  });
});
