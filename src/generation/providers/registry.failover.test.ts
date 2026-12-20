// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Integration-level tests for buildFailoverList cache-aware routing.
 *
 * These exercise the real buildFailoverList (no mock.module). A probe skips the
 * suite when an earlier test replaced the registry module process-globally.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { Config, } from "../../config/schema";
import { clearCachedInputTokens, noteCachedInputTokens, noteCascadeAffinity, } from "../routing/router";
import { AUTO_GEN, } from "../routing/task-signal";
import { INSTANCE_POOL, sharedTokenLedger, } from "../routing/token-ledger";
import { buildFailoverList, buildProviderFallbackMap, registerProvider, unregisterProvider, } from "./registry";
import type { LLMProvider, } from "./types";

let modulePristine = false;
try {
  const empty = buildFailoverList("__probe_missing__", undefined, undefined,);
  const probeName = "__probe_failover_list__";
  const probeProvider: LLMProvider = {
    capabilities: {} as unknown as LLMProvider["capabilities"],
    complete: async () => {
      throw new Error("probe",);
    },
    stream: async () => {
      throw new Error("probe",);
    },
    healthCheck: async () => ({ status: "ok", }),
    listModels: async () => [],
  };

  registerProvider(probeName, probeProvider,);
  const got = buildFailoverList(probeName, undefined, undefined,);
  unregisterProvider(probeName,);
  modulePristine = Array.isArray(empty,) && empty.length === 0 &&
    Array.isArray(got,) && got.length === 1 && got[0]?.name === probeName;
} catch {
  modulePristine = false;
}

const describeReal: (name: string, fn: () => void,) => void = modulePristine
  ? describe
  : (name, fn,) => describe.skip(name, fn,);

function fakeProvider(caps: LLMProvider["capabilities"] = {} as unknown as LLMProvider["capabilities"],): LLMProvider {
  return {
    capabilities: caps,
    complete: async () => {
      throw new Error("unused",);
    },
    stream: async () => {
      throw new Error("unused",);
    },
    healthCheck: async () => ({ status: "ok", }),
    listModels: async () => [],
  };
}

function configWith(
  names: string[],
  opts?: { routing?: Config["generation"]["routing"]; defaultModels?: Record<string, string> },
): Config {
  return {
    generation: {
      providers: {
        openaiCompatible: names.map((name,) => ({ name, })),
      },
      defaultModels: opts?.defaultModels ?? {},
      ...(opts?.routing ? { routing: opts.routing, } : {}),
    },
  } as unknown as Config;
}

function names(list: { name: string; provider: LLMProvider }[],): string[] {
  return list.map((entry,) => entry.name);
}

describeReal("buildFailoverList — cache-aware routing (BUG 10)", () => {
  const registered: string[] = [];

  function reg(name: string, caps: LLMProvider["capabilities"] = {} as unknown as LLMProvider["capabilities"],): void {
    registerProvider(name, fakeProvider(caps,),);
    registered.push(name,);
  }

  beforeEach(() => {
    clearCachedInputTokens();
  },);

  afterEach(() => {
    clearCachedInputTokens();
    for (const name of registered.splice(0,)) { unregisterProvider(name,); }
  },);

  it("orders a cache-hinted non-primary first under default routing (undefined)", () => {
    reg("primary",);
    reg("cached",);

    noteCachedInputTokens("cached", "m-cached", 4096,);

    const config = configWith(["primary", "cached",], {
      defaultModels: { primary: "m-primary", cached: "m-cached", },
    },);

    const result = buildFailoverList("primary", config, AUTO_GEN,);
    expect(names(result,),).toEqual(["cached", "primary",],);
  });

  it("keeps config order when there are no cache hints (default config)", () => {
    reg("primary",);
    reg("fallback",);

    const config = configWith(["primary", "fallback",], {
      defaultModels: { primary: "m-primary", fallback: "m-fallback", },
    },);

    const result = buildFailoverList("primary", config, AUTO_GEN,);
    expect(names(result,),).toEqual(["primary", "fallback",],);
  });

  it("does not reorder or demote on missing/zero/NaN/Inf/negative hints", () => {
    reg("primary",);
    reg("fallback",);

    const config = configWith(["primary", "fallback",], {
      defaultModels: { primary: "m-primary", fallback: "m-fallback", },
    },);

    // Missing hint (nothing recorded) — baseline.
    expect(names(buildFailoverList("primary", config, AUTO_GEN,),),).toEqual(["primary", "fallback",],);

    // Zero / negative / NaN / Inf should not be stored by noteCachedInputTokens.
    noteCachedInputTokens("fallback", "m-fallback", 0,);
    noteCachedInputTokens("fallback", "m-fallback", -5,);
    noteCachedInputTokens("fallback", "m-fallback", Number.NaN,);
    noteCachedInputTokens("fallback", "m-fallback", Number.POSITIVE_INFINITY,);
    noteCachedInputTokens("fallback", "m-fallback", Number.NEGATIVE_INFINITY,);

    expect(names(buildFailoverList("primary", config, AUTO_GEN,),),).toEqual(["primary", "fallback",],);
  });

  it("keeps explicit routing policy behavior (cheapest wins, routingReorders true)", () => {
    reg("expensive", { costPer1kTokens: 10, } as unknown as LLMProvider["capabilities"],);
    reg("cheap", { costPer1kTokens: 1, } as unknown as LLMProvider["capabilities"],);

    const config = configWith(["expensive", "cheap",], {
      defaultModels: { expensive: "m-expensive", cheap: "m-cheap", },
      routing: { strategy: "cheapest", },
    },);

    const result = buildFailoverList("expensive", config, AUTO_GEN,);
    expect(names(result,),).toEqual(["cheap", "expensive",],);
  });

  it("excludes a candidate that declares a required capability false when router is consulted", () => {
    reg("no-tools", { tools: false, } as unknown as LLMProvider["capabilities"],);
    reg("has-tools", { tools: true, } as unknown as LLMProvider["capabilities"],);

    // Force consultation via a real cache hint on a non-excluded candidate.
    noteCachedInputTokens("has-tools", "m-has-tools", 128,);

    const config = configWith(["no-tools", "has-tools",], {
      defaultModels: { "no-tools": "m-no-tools", "has-tools": "m-has-tools", },
    },);

    const signal = {
      ...AUTO_GEN,
      requiresCapabilities: ["tools",] as import("../routing/task-signal").TaskCapability[],
    };

    const result = buildFailoverList("no-tools", config, signal,);
    expect(names(result,),).toEqual(["has-tools",],);
  });

  it("keeps capability-match default order when no hints are present", () => {
    reg("a",);
    reg("b",);
    reg("c",);

    const config = configWith(["a", "b", "c",], {
      defaultModels: { a: "m-a", b: "m-b", c: "m-c", },
    },);

    const result = buildFailoverList("a", config, AUTO_GEN,);
    expect(names(result,),).toEqual(["a", "b", "c",],);
  });

  it("does not consult router or change order when no signal is passed", () => {
    reg("primary",);
    reg("fallback",);

    noteCachedInputTokens("fallback", "m-fallback", 9999,);

    const config = configWith(["primary", "fallback",], {
      defaultModels: { primary: "m-primary", fallback: "m-fallback", },
    },);

    // No signal => buildFailoverList must not route, even with a cache hint.
    const result = buildFailoverList("primary", config, undefined,);
    expect(names(result,),).toEqual(["primary", "fallback",],);
  });
},);

describeReal("Slice 9 — cache affinity", () => {
  const registered: string[] = [];

  function reg(name: string, caps: LLMProvider["capabilities"] = {} as unknown as LLMProvider["capabilities"],): void {
    registerProvider(name, fakeProvider(caps,),);
    registered.push(name,);
  }

  beforeEach(() => {
    clearCachedInputTokens();
  },);

  afterEach(() => {
    clearCachedInputTokens();
    for (const name of registered.splice(0,)) { unregisterProvider(name,); }
  },);

  it("cascade second turn prefers provider holding shared prefix", () => {
    reg("s9-primary",);
    reg("s9-affinity",);

    // Turn 1 was served by s9-affinity with NO reported cache tokens:
    // post-store notes cascade affinity for the serving provider/model,
    // so turn 2 prefers it for the shared prefix.
    noteCascadeAffinity("s9-affinity", "m-affinity",);

    const config = configWith(["s9-primary", "s9-affinity",], {
      defaultModels: { "s9-primary": "m-primary", "s9-affinity": "m-affinity", },
    },);

    const result = buildFailoverList("s9-primary", config, AUTO_GEN,);
    expect(names(result,),).toEqual(["s9-affinity", "s9-primary",],);
  });

  it("absent cache data does not reorder candidates", () => {
    reg("s9-a",);
    reg("s9-b",);

    const config = configWith(["s9-a", "s9-b",], {
      defaultModels: { "s9-a": "m-a", "s9-b": "m-b", },
    },);

    const result = buildFailoverList("s9-a", config, AUTO_GEN,);
    expect(names(result,),).toEqual(["s9-a", "s9-b",],);
  });

  it("cache hint never overrides capability or budget gate", () => {
    // Capability gate: the hinted candidate declares a required
    // capability false, so the router eligibility filter drops it
    // despite the largest cache hint.
    reg("s9-notools", { tools: false, } as unknown as LLMProvider["capabilities"],);
    reg("s9-hasty", { tools: true, } as unknown as LLMProvider["capabilities"],);
    noteCachedInputTokens("s9-notools", "m-notools", 4096,);

    const capConfig = configWith(["s9-notools", "s9-hasty",], {
      defaultModels: { "s9-notools": "m-notools", "s9-hasty": "m-hasty", },
    },);

    const capSignal = {
      ...AUTO_GEN,
      requiresCapabilities: ["tools",] as import("../routing/task-signal").TaskCapability[],
    };

    expect(names(buildFailoverList("s9-notools", capConfig, capSignal,),),).toEqual(["s9-hasty",],);

    // Budget gate: the hinted candidate is instance-pool exhausted, so
    // the Slice 8 ledger filter drops it before ranking ever sees it.
    reg("s9-exhausted",);
    reg("s9-fresh",);
    noteCachedInputTokens("s9-exhausted", "m-exhausted", 4096,);
    sharedTokenLedger.applyUsageReports({
      scope: INSTANCE_POOL,
      provider: "s9-exhausted",
      model: "m-exhausted",
      reports: [{ status: "exhausted", resetsAt: new Date(Date.now() + 3_600_000,).toISOString(), },],
    },);

    const budgetConfig = configWith(["s9-exhausted", "s9-fresh",], {
      defaultModels: { "s9-exhausted": "m-exhausted", "s9-fresh": "m-fresh", },
    },);

    expect(names(buildFailoverList("s9-exhausted", budgetConfig, AUTO_GEN,),),).toEqual(["s9-fresh",],);
  });
},);

describeReal("buildProviderFallbackMap — scan diagnostic naming", () => {
  const registered: string[] = [];

  afterEach(() => {
    for (const name of registered.splice(0,)) { unregisterProvider(name,); }
  },);

  function reg(name: string,): void {
    registerProvider(name, fakeProvider(),);
    registered.push(name,);
  }

  it("maps each configured provider to the next configured one, last omitted", () => {
    reg("alpha",);
    reg("beta",);
    reg("gamma",);
    expect(buildProviderFallbackMap(configWith(["alpha", "beta", "gamma",],),),).toEqual({
      alpha: "beta",
      beta: "gamma",
    },);
  });

  it("skips unregistered names and degrades to empty without config", () => {
    reg("alpha",);
    expect(buildProviderFallbackMap(configWith(["alpha", "ghost", "beta",],),),).toEqual({},);
    expect(buildProviderFallbackMap(undefined,),).toEqual({},);
    expect(buildProviderFallbackMap(configWith(["alpha",],),),).toEqual({},);
  });
},);
