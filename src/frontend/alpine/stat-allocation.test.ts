// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { statAllocation, statAllocationFactory, type StatAllocationState, } from "./stat-allocation";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json([],);

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: ((url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      return handler(url, opts,);
    }) satisfies ApiFetchMock,
  }),);
}

const baseCtx = (): StatAllocationState => {
  const state = Object.create(statAllocation,) as StatAllocationState;
  state.saActorId = null;
  state.saWorldId = "";
  state.stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, };
  state.statMin = 8;
  state.statMax = 15;
  state.budget = 27;
  state.requiresStats = 1;
  state.configLoaded = true;
  state.pointBuyCost = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9, };
  state.catalog = [];
  state.selectedTraits = [];
  state.loading = false;
  state.saving = false;
  state.error = "";
  state.message = "";
  return state;
};

afterEach(() => {
  calls = [];
  handler = async () => Response.json([],);
},);

describeOrSkip("statAllocation.setBinding", () => {
  test("binds and resets draft state", () => {
    const ctx = baseCtx();
    ctx.setBinding("actor-1", "world-1",);
    expect(ctx.saActorId,).toBe("actor-1",);
    expect(ctx.saWorldId,).toBe("world-1",);
    expect(ctx.selectedTraits,).toEqual([],);
  });
},);

describeOrSkip("statAllocation.budget", () => {
  test("remaining uses point-buy costs (matches server table)", () => {
    const ctx = baseCtx();
    ctx.stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8, };
    // 9 + 7 + 5 + 4 + 2 + 0 = 27 — exactly the default budget
    expect(ctx.budgetRemaining(),).toBe(0,);
    ctx.stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, };
    // 2 * 6 = 12
    expect(ctx.budgetRemaining(),).toBe(27 - 12,);
  });

  test("nudge clamps to min/max", () => {
    const ctx = baseCtx();
    ctx.nudge("str", -100,);
    expect(ctx.stats.str,).toBe(8,);
    ctx.nudge("str", 100,);
    expect(ctx.stats.str,).toBe(15,);
  });

  test("modifier matches floor((stat-10)/2)", () => {
    const ctx = baseCtx();
    ctx.stats.str = 14;
    expect(ctx.modifier("str",),).toBe(2,);
    ctx.stats.str = 8;
    expect(ctx.modifier("str",),).toBe(-1,);
  });
},);

describeOrSkip("statAllocation.toggleTrait", () => {
  test("adds and removes", () => {
    const ctx = baseCtx();
    ctx.toggleTrait("fast_reflexes",);
    expect(ctx.selectedTraits,).toEqual(["fast_reflexes",],);
    ctx.toggleTrait("fast_reflexes",);
    expect(ctx.selectedTraits,).toEqual([],);
  });
},);

describeOrSkip("statAllocation.loadConfig", () => {
  test("applies server bounds and cost table", async () => {
    const ctx = baseCtx();
    ctx.setBinding("actor-1", "world-custom",);
    handler = async (url: string,) => {
      if (url.includes("/stat-config",)) {
        return Response.json({
          requiresStats: 1,
          statPointBudget: 20,
          statMin: 6,
          statMax: 14,
          pointBuyCost: { 6: 0, 7: 1, 14: 9, },
        },);
      }

      return Response.json([],);
    };

    await ctx.loadConfig("world-custom",);

    expect(ctx.budget,).toBe(20,);
    expect(ctx.statMin,).toBe(6,);
    expect(ctx.statMax,).toBe(14,);
    expect(ctx.pointBuyCost[14],).toBe(9,);
    expect(ctx.configLoaded,).toBe(true,);
    expect(ctx.requiresStats,).toBe(1,);
    expect(ctx.canAllocate(),).toBe(true,);
  });

  test("records requiresStats=0 worlds as not allocatable", async () => {
    const ctx = baseCtx();
    handler = async () =>
      Response.json({
        requiresStats: 0,
        statPointBudget: 27,
        statMin: 8,
        statMax: 15,
        pointBuyCost: {},
      },);

    await ctx.loadConfig("world-no-stats",);

    expect(ctx.requiresStats,).toBe(0,);
    expect(ctx.canAllocate(),).toBe(false,);
  });

  test("starts unconfigured and ignores nudges until loaded", async () => {
    const ctx = Object.create(statAllocation,) as StatAllocationState;
    ctx.statMin = null;
    ctx.statMax = null;
    ctx.budget = null;
    ctx.configLoaded = false;
    ctx.stats = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, };

    expect(ctx.budgetRemaining(),).toBe(0,);
    ctx.nudge("str", 1,);
    expect(ctx.stats.str,).toBe(10,);
  });

  test("surfaces config load failure", async () => {
    const ctx = baseCtx();
    handler = async () => new Response("nope", { status: 500, },);

    await ctx.loadConfig("world-missing",);

    expect(ctx.error,).not.toBe("",);
  });
},);

describeOrSkip("statAllocation.load", () => {
  test("loads config, catalog and stored allocation in one pass", async () => {
    const ctx = baseCtx();
    ctx.setBinding("actor-1", "world-1",);
    ctx.setBinding("actor-1", "world-1",);
    handler = async (url: string,) => {
      if (url.includes("/stat-config",)) {
        return Response.json({
          requiresStats: 1,
          statPointBudget: 27,
          statMin: 8,
          statMax: 15,
          pointBuyCost: { 8: 0, 15: 9, },
        },);
      }

      if (url.includes("/trait-catalog",)) {
        return Response.json([{ id: "trait-1", },],);
      }

      if (url.includes("/stat-allocation/actor-1",)) {
        return Response.json({
          stats: { str: 20, dex: 10, con: 10, int: 10, wis: 10, cha: 10, },
          traitIds: ["trait-1",],
        },);
      }

      return Response.json([],);
    };

    await ctx.load();

    expect(ctx.loading,).toBe(false,);
    expect(ctx.configLoaded,).toBe(true,);
    expect(ctx.canAllocate(),).toBe(true,);
    expect(ctx.catalog.length,).toBe(1,);
    expect(ctx.stats.str,).toBe(15,);
    expect(ctx.selectedTraits,).toEqual(["trait-1",],);
  });

  test("404 from loadStored is the empty state, not an error (D-B1)", async () => {
    const ctx = baseCtx();
    ctx.setBinding("actor-1", "world-1",);
    handler = async (url: string,) => {
      if (url.includes("/stat-config",)) {
        return Response.json({
          requiresStats: 0,
          statPointBudget: 27,
          statMin: 8,
          statMax: 15,
          pointBuyCost: {},
        },);
      }

      if (url.includes("/trait-catalog",)) {
        return Response.json([],);
      }

      if (url.includes("/stat-allocation/actor-1",)) {
        return new Response("not found", { status: 404, },);
      }

      return Response.json([],);
    };

    await ctx.load();

    expect(ctx.error,).toBe("",);
    expect(ctx.configLoaded,).toBe(true,);
    expect(ctx.canAllocate(),).toBe(false,);
    const storedCall = calls.find((call,) => call.url.includes("/stat-allocation/actor-1",));
    expect((storedCall?.opts as { allowNon2xx?: boolean } | undefined)?.allowNon2xx,).toBe(true,);
  });

  test("non-404 failure from loadStored surfaces an error", async () => {
    const ctx = baseCtx();
    ctx.setBinding("actor-1", "world-1",);
    handler = async (url: string,) => {
      if (url.includes("/stat-config",)) {
        return Response.json({
          requiresStats: 1,
          statPointBudget: 27,
          statMin: 8,
          statMax: 15,
          pointBuyCost: {},
        },);
      }

      if (url.includes("/trait-catalog",)) {
        return Response.json([],);
      }

      if (url.includes("/stat-allocation/actor-1",)) {
        return new Response("boom", { status: 500, },);
      }

      return Response.json([],);
    };

    await ctx.load();

    expect(ctx.error,).not.toBe("",);
  });

  test("no-ops without a world binding", async () => {
    const ctx = baseCtx();

    await ctx.load();

    expect(ctx.loading,).toBe(false,);
    expect(calls.length,).toBe(0,);
  });
},);

describeOrSkip("statAllocation.save", () => {
  test("PUTs worldId + stats + traitIds and surfaces server error", async () => {
    const ctx = baseCtx();
    ctx.setBinding("actor-1", "world-1",);
    ctx.requiresStats = 1;
    handler = async (url: string,) => {
      if (url.includes("/stat-allocation/",)) {
        return new Response(JSON.stringify({ error: "Point-buy cost 99 exceeds budget 27", },), { status: 422, },);
      }

      return Response.json([],);
    };

    await ctx.save();

    expect(calls.some((call,) => call.url.includes("/api/v1/rpg/stat-allocation/actor-1",)),).toBe(true,);
    expect(ctx.error,).toContain("exceeds budget",);
  });

  test("save is blocked without a fetch when the world does not require stats", async () => {
    const ctx = baseCtx();
    ctx.requiresStats = 0;
    ctx.setBinding("actor-1", "world-no-stats",);

    await ctx.save();

    expect(ctx.canAllocate(),).toBe(false,);
    expect(calls.some((call,) => call.url.includes("/stat-allocation/",)),).toBe(false,);
    expect(ctx.error,).not.toBe("",);
  });
},);

describeOrSkip("statAllocationFactory", () => {
  test("binds actor + world", () => {
    const state = statAllocationFactory("actor-9", "world-9",);
    expect(state.saActorId,).toBe("actor-9",);
    expect(state.saWorldId,).toBe("world-9",);
  });
},);
