// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Resolution-branch coverage for the provider registry
 * (src/generation/providers/registry.ts).
 *
 * `callWithFailover` cancellation semantics are covered by
 * registry.test.ts; here: listProviders, buildFailoverList, the
 * resolveProvider server-default/BYO paths, and initializeProviders.
 * All provider names are `sm-cov-*` unique so the shared global
 * registry is never polluted for other test files.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { getHealthCache, } from "../../admin/provider-health";
import type { ProviderHealthStatus, } from "../../admin/provider-health";
import { loadConfig, } from "../../config/load";
import type { Config, } from "../../config/schema";
import { encryptValue, } from "../../crypto";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { setRoutingCatalog, } from "../../models/grading-characteristics-catalog";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { createTestDb, } from "../../test-utils/create-test-db";
import { MockLLMProvider, } from "../../test-utils/mock-provider";
import type { GenerationRoutingConfig, } from "../routing/routing-config";
import type { TaskSignal, } from "../routing/task-signal";
import {
  buildFailoverList,
  getProvider,
  initializeProviders,
  listProviders,
  registerProvider,
  resolveProvider,
  unregisterProvider,
} from "./registry";
import type { ProviderCapabilities, } from "./types";
import { ByoKeyDecryptError, } from "./user-api-key";

import {
  clearRoutingDecisions,
  getRoutingDecisions,
  ROUTING_DECISION_OBSERVABILITY_ENV,
} from "../routing/decision-record";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Resolution-branch coverage for the provider registry
 * (src/generation/providers/registry.ts).
 *
 * `callWithFailover` cancellation semantics are covered by
 * registry.test.ts; here: listProviders, buildFailoverList, the
 * resolveProvider server-default/BYO paths, and initializeProviders.
 * All provider names are `sm-cov-*` unique so the shared global
 * registry is never polluted for other test files.
 */

import { clearCachedInputTokens, noteCachedInputTokens, } from "../routing/router";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Resolution-branch coverage for the provider registry
 * (src/generation/providers/registry.ts).
 *
 * `callWithFailover` cancellation semantics are covered by
 * registry.test.ts; here: listProviders, buildFailoverList, the
 * resolveProvider server-default/BYO paths, and initializeProviders.
 * All provider names are `sm-cov-*` unique so the shared global
 * registry is never polluted for other test files.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Resolution-branch coverage for the provider registry
 * (src/generation/providers/registry.ts).
 *
 * `callWithFailover` cancellation semantics are covered by
 * registry.test.ts; here: listProviders, buildFailoverList, the
 * resolveProvider server-default/BYO paths, and initializeProviders.
 * All provider names are `sm-cov-*` unique so the shared global
 * registry is never polluted for other test files.
 */

/** Base generation config with no providers and an unresolvable default. */
function emptyConfig(): Config {
  return {
    ...loadConfig(),
    generation: {
      providers: {
        openaiCompatible: [],
        anthropic: undefined,
        ollamaNative: undefined,
        sd: undefined,
      },
      defaultProvider: "sm-cov-unresolvable",
      defaultModels: {},
    },
  };
}

/** Register a mock under a unique name (idempotent across suite reruns). */
function registerMock(name: string,): MockLLMProvider {
  const mock = new MockLLMProvider();
  registerProvider(name, mock,);
  const registered = getProvider(name,);
  if (!registered) { throw new Error(`registration failed for ${name}`,); }
  return mock;
}

/**
 * Register a mock carrying price metadata, which is what the router ranks on.
 * `capabilities` is readonly on the mock, so it is written through a widened
 * view of the same instance — the registry keeps the real provider object.
 * @param name - unique provider name
 * @param costPer1kTokens - price the router should rank this provider by
 * @returns the registered mock
 */
function registerPriced(name: string, costPer1kTokens: number,): MockLLMProvider {
  const mock = registerMock(name,);
  const priced = mock as unknown as { capabilities: ProviderCapabilities };
  priced.capabilities = { ...mock.capabilities, costPer1kTokens, };
  return mock;
}

/**
 * Config carrying a routing policy, with `names` as the configured secondaries
 * (the primary is passed separately, so it never appears in this list).
 * @param strategy - the ordering policy under test
 * @param names - configured secondary provider instances
 * @returns a config whose `generation.routing` is set
 */
function routingConfig(
  strategy: GenerationRoutingConfig["strategy"],
  names: string[],
): Config {
  const config = emptyConfig();
  config.generation.routing = { strategy, };
  config.generation.providers.openaiCompatible = names.map((name,) => ({
    name,
    label: name,
    baseUrl: "http://localhost:8080/v1",
    model: "m",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: false,
    models: {},
  }));

  return config;
}

/** A chat turn signal — the production shape a generate dispatch carries. */
const TURN: TaskSignal = { taskType: "interactive-turn", };

/** One recent advisory row matching a candidate identity. */
function catalogRow(provider: string, model: string, verdict: string,): GradingCharacteristicRow {
  const end = Date.now() - 60_000;

  return {
    provider,
    model,
    profile: "",
    tier: "",
    task_type: "",
    surface: "",
    context_band: "",
    verdict,
    confidence: 0.9,
    sample_count: 10,
    use_scenario_tags_json: "[]",
    pitfall_tags_json: "[]",
    evidence_refs_json: "[]",
    quality_score: 0.8,
    error_rate: 0,
    latency_p50_ms: 100,
    latency_p95_ms: 200,
    cost_per_1k_observed: null,
    window_start: new Date(end - 60_000,).toISOString(),
    window_end: new Date(end,).toISOString(),
    last_graded_at: new Date(end,).toISOString(),
    rubric_version: "v1",
    source: "shadow",
  };
}

let testDb: Kysely<DB>;
let testSqlite: Database;

beforeAll(async () => {
  try {
    createLogger({ level: "error", },);
  } catch {
    // Logger already initialized by another test file — reuse it.
  }

  const env = await createTestDb();
  testDb = env.db;
  testSqlite = env.sqlite;
},);

afterAll(() => {
  for (
    const name of [
      "sm-cov-list-a",
      "sm-cov-list-b",
      "sm-cov-fail-a",
      "sm-cov-fail-b",
      "sm-cov-fail-c",
      "sm-cov-partial",
      "sm-cov-no-gen",
      "sm-cov-sig",
      "sm-cov-res-a",
      "sm-cov-res-fb",
      "sm-cov-byo-a",
      "sm-cov-byo-b",
      "sm-cov-byo-blocked",
      "sm-cov-byo-anthropic",
      "sm-cov-init-a",
      "sm-cov-route-a",
      "sm-cov-route-b",
      "sm-cov-route-c",
      "sm-cov-rr-a",
      "sm-cov-rr-b",
      "sm-cov-rr-c",
      "sm-cov-noop-a",
      "sm-cov-noop-b",
      "sm-cov-deepl",
      "sm-cov-lt",
      "sm-cov-gt",
      "sm-cov-catalog-a",
      "sm-cov-catalog-b",
      "sm-cov-cache-a",
      "sm-cov-cache-b",
      "sm-cov-nohint-a",
      "sm-cov-nohint-b",
      "sm-cov-cap-a",
      "sm-cov-cap-b",
    ]
  ) { unregisterProvider(name,); }

  testSqlite.close();
},);

describe("listProviders / registerProvider", () => {
  test("lists a uniquely registered provider with its capabilities", () => {
    registerMock("sm-cov-list-a",);
    const entries = listProviders();
    const found = entries.find((e,) => e.name === "sm-cov-list-a");
    expect(found,).toBeDefined();
    expect(found?.capabilities.text,).toBe(true,);
  });

  test("re-registering a name keeps the original entry", () => {
    const first = registerMock("sm-cov-list-b",);
    registerProvider("sm-cov-list-b", new MockLLMProvider(),);
    expect(getProvider("sm-cov-list-b",),).toBe(first,);
  });

  test("returns undefined for unknown provider names", () => {
    expect(getProvider("sm-cov-no-such-provider",),).toBeUndefined();
  });
});

describe("buildFailoverList", () => {
  test("returns empty for an unregistered primary", () => {
    expect(buildFailoverList("sm-cov-no-such-provider",),).toEqual([],);
  });

  test("returns just the primary when no config is given", () => {
    registerMock("sm-cov-fail-a",);
    const list = buildFailoverList("sm-cov-fail-a",);
    expect(list.map((e,) => e.name),).toEqual(["sm-cov-fail-a",],);
  });

  // BUG: a partial Config (tests build stubs; `callAux` forwards whatever it
  // was handed) must degrade to the primary-only list. Dereferencing
  // `config.generation.providers` unguarded threw a TypeError that aborted
  // the dispatch and was swallowed by the caller's catch, turning a working
  // memory extraction into a silent empty result.
  test("degrades to primary-only for a partial config with no providers block", () => {
    registerMock("sm-cov-partial",);
    const partial = { generation: {}, } as unknown as Config;
    expect(() => buildFailoverList("sm-cov-partial", partial,)).not.toThrow();
    expect(buildFailoverList("sm-cov-partial", partial,).map((e,) => e.name),).toEqual(["sm-cov-partial",],);
  });

  test("degrades to primary-only when generation is absent entirely", () => {
    registerMock("sm-cov-no-gen",);
    const partial = {} as Config;
    expect(buildFailoverList("sm-cov-no-gen", partial,).map((e,) => e.name),).toEqual(["sm-cov-no-gen",],);
  });

  test("routes without throwing when a signal accompanies a partial config", () => {
    registerMock("sm-cov-sig",);
    const partial = { generation: { providers: {}, }, } as unknown as Config;
    const list = buildFailoverList("sm-cov-sig", partial, { taskType: "interactive-turn", },);
    expect(list.map((e,) => e.name),).toEqual(["sm-cov-sig",],);
  });

  /** */
  test("excludes translation-only providers from the failover chain", () => {
    registerMock("sm-cov-fail-b",);
    registerMock("sm-cov-deepl",);
    registerMock("sm-cov-lt",);
    registerMock("sm-cov-gt",);
    const config = emptyConfig();
    config.generation.providers.deepl = {
      name: "sm-cov-deepl",
      label: "DeepL",
      authKey: "k",
      freeTier: true,
      model: "en-us",
      timeout: 1000,
      retries: 0,
      allowUserApiKey: false,
    };

    config.generation.providers.libretranslate = {
      name: "sm-cov-lt",
      label: "LibreTranslate",
      baseUrl: "http://localhost:5000",
      model: "en",
      timeout: 1000,
      retries: 0,
      allowUserApiKey: false,
    };

    config.generation.providers.googleTranslate = {
      name: "sm-cov-gt",
      label: "Google Translate",
      apiKey: "k",
      model: "en",
      timeout: 1000,
      retries: 0,
      allowUserApiKey: false,
    };

    // Regression for the translation-into-chat-turn bug: configured
    // translation providers must never join an LLM failover chain (they
    // stay registered for the translator model-role path).
    const list = buildFailoverList("sm-cov-fail-b", config,);
    expect(list.map((e,) => e.name),).toEqual(["sm-cov-fail-b",],);
    expect(getProvider("sm-cov-deepl",),).toBeDefined();
    expect(getProvider("sm-cov-lt",),).toBeDefined();
    expect(getProvider("sm-cov-gt",),).toBeDefined();
  });

  test("adds only registered secondaries from config", () => {
    registerMock("sm-cov-fail-b",);
    registerMock("sm-cov-fail-c",);
    const config = emptyConfig();
    config.generation.providers.openaiCompatible = [
      {
        name: "sm-cov-fail-c",
        label: "C",
        baseUrl: "http://localhost:8080/v1",
        model: "m",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: false,
        models: {},
      },
      {
        name: "sm-cov-never-registered",
        label: "X",
        baseUrl: "http://localhost:8080/v1",
        model: "m",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: false,
        models: {},
      },
    ];

    const list = buildFailoverList("sm-cov-fail-b", config,);
    expect(list.map((e,) => e.name),).toEqual(["sm-cov-fail-b", "sm-cov-fail-c",],);
  });

  /**
   * BUG: the old tail was `[result[0], ...routed.fallbacks]` — the caller's
   * primary plus the router's chain. With A primary, B and C configured and C
   * cheapest, the router returned `{ primary: C, fallbacks: [B, A] }` and this
   * function emitted `[A, B, A]`: C was never attempted and A was retried,
   * burning a second timeout and a second `circuitBreaker.onFailure`.
   */
  test("emits the router's whole order, with the cheapest provider exactly once", () => {
    registerPriced("sm-cov-route-a", 0.03,);
    registerPriced("sm-cov-route-b", 0.02,);
    registerPriced("sm-cov-route-c", 0.01,);
    const config = routingConfig("cheapest", ["sm-cov-route-b", "sm-cov-route-c",],);
    const names = buildFailoverList("sm-cov-route-a", config, TURN,).map((e,) => e.name);
    expect(names,).toEqual(["sm-cov-route-c", "sm-cov-route-b", "sm-cov-route-a",],);
    expect(new Set(names,).size,).toBe(3,);
  });

  /**
   * BUG: `buildFailoverList` built `new ModelRouter(...)` per call, so the
   * round-robin cursor was always 0 and the strategy never rotated outside a
   * test that reused one instance. Driven through the production entry point so
   * the regression cannot hide behind a hand-built router again.
   */
  test("round-robin rotates the primary across sequential dispatches", () => {
    registerPriced("sm-cov-rr-a", 0.01,);
    registerPriced("sm-cov-rr-b", 0.01,);
    registerPriced("sm-cov-rr-c", 0.01,);
    const config = routingConfig("round-robin", ["sm-cov-rr-b", "sm-cov-rr-c",],);
    const primaries = [0, 1, 2, 0,].map(() => buildFailoverList("sm-cov-rr-a", config, TURN,)[0]!.name);
    expect(primaries,).toEqual(["sm-cov-rr-a", "sm-cov-rr-b", "sm-cov-rr-c", "sm-cov-rr-a",],);
  });

  /**
   * The shipped default (`capability-match`, no rules, no cap) is the
   * pre-routing behaviour. Running the router on it would drop a fallback that
   * declares a required capability `false` — an eligibility change no caller
   * ever asked for.
   */
  test("the default policy leaves the config order untouched, ineligible fallbacks included", () => {
    registerPriced("sm-cov-noop-a", 0.01,);
    const fallback = registerPriced("sm-cov-noop-b", 0.02,);
    const noTools = fallback as unknown as { capabilities: ProviderCapabilities };
    noTools.capabilities = { ...fallback.capabilities, tools: false, };
    const config = routingConfig("capability-match", ["sm-cov-noop-b",],);
    const names = buildFailoverList("sm-cov-noop-a", config, {
      ...TURN,
      requiresCapabilities: ["tools",],
    },).map((e,) => e.name);

    expect(names,).toEqual(["sm-cov-noop-a", "sm-cov-noop-b",],);
  });

  test("injects the boot-time catalog into the advisory tie-break", () => {
    registerMock("sm-cov-catalog-a",);
    registerMock("sm-cov-catalog-b",);
    const config = routingConfig("capability-match", ["sm-cov-catalog-b",],);
    config.generation.routing!.characteristicTieBreak = true;
    config.generation.defaultModels = {
      "sm-cov-catalog-a": "catalog-primary",
      "sm-cov-catalog-b": "catalog-fallback",
    };

    setRoutingCatalog([catalogRow("sm-cov-catalog-a", "catalog-primary", "poor",),],);
    try {
      const names = buildFailoverList("sm-cov-catalog-a", config, TURN,).map((e,) => e.name);
      expect(names,).toEqual(["sm-cov-catalog-b", "sm-cov-catalog-a",],);
    } finally {
      setRoutingCatalog([],);
    }
  });

  /**
   * BUG: the cache-residency tie-break was unreachable under default routing.
   * The candidate annotation lived inside the `routingReorders()` gate, so a
   * recorded hint never moved the hinted fallback first. A positive hint now
   * consults the router, which under the default policy only applies the
   * cache tie-break — no strategy reorder.
   */
  test("a positive cache hint promotes the hinted fallback under default routing", () => {
    clearCachedInputTokens();
    registerMock("sm-cov-cache-a",);
    registerMock("sm-cov-cache-b",);
    const config = routingConfig("capability-match", ["sm-cov-cache-b",],);
    config.generation.defaultModels = { "sm-cov-cache-a": "a-model", "sm-cov-cache-b": "b-model", };
    noteCachedInputTokens("sm-cov-cache-b", "b-model", 128,);
    const names = buildFailoverList("sm-cov-cache-a", config, TURN,).map((e,) => e.name);
    expect(names,).toEqual(["sm-cov-cache-b", "sm-cov-cache-a",],);
    clearCachedInputTokens();
  });

  test("zero, non-finite, and missing cache hints leave the config order untouched", () => {
    clearCachedInputTokens();
    noteCachedInputTokens("sm-cov-nohint-b", "b-model", 0,);
    noteCachedInputTokens("sm-cov-nohint-b", "b-model", Number.NaN,);
    registerMock("sm-cov-nohint-a",);
    registerMock("sm-cov-nohint-b",);
    const config = routingConfig("capability-match", ["sm-cov-nohint-b",],);
    config.generation.defaultModels = { "sm-cov-nohint-a": "a-model", "sm-cov-nohint-b": "b-model", };
    const names = buildFailoverList("sm-cov-nohint-a", config, TURN,).map((e,) => e.name);
    expect(names,).toEqual(["sm-cov-nohint-a", "sm-cov-nohint-b",],);
    clearCachedInputTokens();
  });

  /**
   * Narrow-consult mitigation: consulting the router on a positive hint also
   * applies the eligibility filter, so an explicit `capability:false`
   * fallback stays excluded instead of leaking back into the chain.
   */
  test("capability-false fallbacks stay excluded when a hint triggers consultation", () => {
    clearCachedInputTokens();
    const primary = registerMock("sm-cov-cap-a",);
    const primaryCaps = primary as unknown as { capabilities: ProviderCapabilities };
    primaryCaps.capabilities = { ...primaryCaps.capabilities, tools: true, };
    const fallback = registerMock("sm-cov-cap-b",);
    const noTools = fallback as unknown as { capabilities: ProviderCapabilities };
    noTools.capabilities = { ...fallback.capabilities, tools: false, };
    const config = routingConfig("capability-match", ["sm-cov-cap-b",],);
    config.generation.defaultModels = { "sm-cov-cap-a": "a-model", "sm-cov-cap-b": "b-model", };
    noteCachedInputTokens("sm-cov-cap-b", "b-model", 512,);
    const names = buildFailoverList("sm-cov-cap-a", config, {
      ...TURN,
      requiresCapabilities: ["tools",],
    },).map((e,) => e.name);

    expect(names,).toEqual(["sm-cov-cap-a",],);
    clearCachedInputTokens();
  });
});

/**
 * Owned resources: the live cache array from getHealthCache() is saved and
 * restored in `finally` (no blanket reset); fixtures use unique `sm-cov-health-*`
 * provider names. No ports, paths or other global state are touched.
 */
describe("buildFailoverList — provider health cache", () => {
  const PRIMARY = "sm-cov-health-primary";
  const BAD = "sm-cov-health-bad";
  const GOOD = "sm-cov-health-good";

  function status(name: string, s: ProviderHealthStatus["status"],): ProviderHealthStatus {
    return { name, label: name, status: s, models: [], lastChecked: "2026-01-01T00:00:00.000Z", };
  }

  function withCache<T,>(statuses: ProviderHealthStatus[], run: () => T,): T {
    const cache = getHealthCache();
    const saved = [...cache,];
    cache.length = 0;
    cache.push(...statuses,);
    try {
      return run();
    } finally {
      cache.length = 0;
      cache.push(...saved,);
    }
  }

  function config(): Config {
    const c = emptyConfig();
    c.generation.providers.openaiCompatible = [BAD, GOOD,].map((name,) => ({
      name,
      label: name,
      baseUrl: "http://localhost:8080/v1",
      model: "m",
      timeout: 1000,
      retries: 0,
      allowUserApiKey: false,
      models: {},
    }));

    return c;
  }

  test("excludes a provider reported unhealthy by the cache", () => {
    registerMock(PRIMARY,);
    registerMock(BAD,);
    registerMock(GOOD,);
    withCache([status(BAD, "unreachable",),], () => {
      expect(buildFailoverList(PRIMARY, config(),).map((e,) => e.name),).toEqual([PRIMARY, GOOD,],);
    },);
  });

  test("no health data leaves the config order untouched", () => {
    registerMock(PRIMARY,);
    registerMock(BAD,);
    registerMock(GOOD,);
    withCache([], () => {
      expect(buildFailoverList(PRIMARY, config(),).map((e,) => e.name),).toEqual([PRIMARY, BAD, GOOD,],);
    },);
  });

  test("all-unhealthy candidates yield an empty chain (fail closed)", () => {
    registerMock(PRIMARY,);
    registerMock(BAD,);
    registerMock(GOOD,);
    withCache([status(PRIMARY, "error",), status(BAD, "unreachable",), status(GOOD, "unreachable",),], () => {
      expect(buildFailoverList(PRIMARY, config(),),).toEqual([],);
    },);
  });
});

describe("resolveProvider", () => {
  test("resolves an explicit provider and model without a BYO key", async () => {
    registerMock("sm-cov-res-a",);
    const resolved = await resolveProvider({
      provider: "sm-cov-res-a",
      model: "model-1",
      config: emptyConfig(),
    },);

    expect(resolved.resolvedProviderName,).toBe("sm-cov-res-a",);
    expect(resolved.resolvedModel,).toBe("model-1",);
    expect(resolved.resolvedApiKey,).toBeUndefined();
    expect(resolved.provider,).toBe(getProvider("sm-cov-res-a",)!,);
  });

  test("falls back to the first configured instance when no default is set", async () => {
    registerMock("sm-cov-res-fb",);
    const config = emptyConfig();
    config.generation.defaultProvider = "";
    config.generation.providers.openaiCompatible = [
      {
        name: "sm-cov-res-fb",
        label: "FB",
        baseUrl: "http://localhost:8080/v1",
        model: "fb-model",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: false,
        models: {},
      },
    ];

    config.generation.defaultModels = { "sm-cov-res-fb": "fb-model", };
    const resolved = await resolveProvider({ config, },);
    expect(resolved.resolvedProviderName,).toBe("sm-cov-res-fb",);
    expect(resolved.resolvedModel,).toBe("fb-model",);
  });

  test("resolveProvider ignores unset chat settings and falls to server default", async () => {
    // No gm_config pin reader exists in resolveProvider (callers thread it)
    // (Slice 1 audit): with no explicit provider the server default wins.
    registerMock("sm-cov-res-default",);
    const config = emptyConfig();
    config.generation.defaultProvider = "sm-cov-res-default";
    config.generation.defaultModels = { "sm-cov-res-default": "default-model", };
    const resolved = await resolveProvider({ config, },);
    expect(resolved.resolvedProviderName,).toBe("sm-cov-res-default",);
    expect(resolved.resolvedModel,).toBe("default-model",);
  });

  test("resolveProvider honors explicit provider argument over server default", async () => {
    registerMock("sm-cov-res-explicit",);
    registerMock("sm-cov-res-server-default",);
    const config = emptyConfig();
    config.generation.defaultProvider = "sm-cov-res-server-default";
    config.generation.defaultModels = {
      "sm-cov-res-server-default": "server-model",
      "sm-cov-res-explicit": "explicit-model",
    };

    const resolved = await resolveProvider({ provider: "sm-cov-res-explicit", config, },);
    expect(resolved.resolvedProviderName,).toBe("sm-cov-res-explicit",);
    expect(resolved.resolvedModel,).toBe("explicit-model",);
  });

  test("throws for a provider that is not registered", async () => {
    await expect(resolveProvider({
      provider: "sm-cov-no-such-provider",
      model: "m",
      config: emptyConfig(),
    },),).rejects.toThrow("No provider resolved",);
  });

  test("prefers the user BYO key when decryption succeeds", async () => {
    registerMock("sm-cov-byo-a",);
    const secret = "sm-cov-test-secret-key";
    await testDb.insertInto("users",).values({
      id: "byo-user",
      username: "byo-user",
      display_name: "BYO User",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    await testDb.insertInto("user_api_keys",).values({
      id: crypto.randomUUID(),
      user_id: "byo-user",
      provider_name: "sm-cov-byo-a",
      api_key_encrypted: await encryptValue("sk-byo-secret", secret,),
    },).execute();

    const config = emptyConfig();
    config.byoKey = { enabled: true, encryptionKey: secret, } as Config["byoKey"];
    const resolved = await resolveProvider({
      provider: "sm-cov-byo-a",
      model: "m",
      userId: "byo-user",
      config,
      db: testDb,
    },);

    expect(resolved.resolvedApiKey,).toBe("sk-byo-secret",);
  });

  test("ignores a stored BYO key when the provider sets allowUserApiKey: false", async () => {
    registerMock("sm-cov-byo-blocked",);
    const secret = "sm-cov-test-secret-key";
    await testDb.insertInto("users",).values({
      id: "byo-user-blocked",
      username: "byo-user-blocked",
      display_name: "Blocked BYO",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    await testDb.insertInto("user_api_keys",).values({
      id: crypto.randomUUID(),
      user_id: "byo-user-blocked",
      provider_name: "sm-cov-byo-blocked",
      api_key_encrypted: await encryptValue("sk-byo-secret", secret,),
    },).execute();

    const config = emptyConfig();
    config.byoKey = { enabled: true, encryptionKey: secret, } as Config["byoKey"];
    config.generation.providers.openaiCompatible = [
      {
        name: "sm-cov-byo-blocked",
        label: "Blocked",
        baseUrl: "http://localhost:8080/v1",
        apiKey: "sk-server-key",
        model: "m",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: false,
        models: {},
      },
    ];

    const resolved = await resolveProvider({
      provider: "sm-cov-byo-blocked",
      model: "m",
      userId: "byo-user-blocked",
      config,
      db: testDb,
    },);

    expect(resolved.resolvedApiKey,).toBeUndefined();
    expect(await resolved.resolveApiKey("sm-cov-byo-blocked",),).toBeUndefined();
  });

  test("ignores a stored BYO key when the anthropic instance sets allowUserApiKey: false", async () => {
    registerMock("sm-cov-byo-anthropic",);
    const secret = "sm-cov-test-secret-key";
    await testDb.insertInto("users",).values({
      id: "byo-user-anthropic",
      username: "byo-user-anthropic",
      display_name: "Anthropic BYO",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    await testDb.insertInto("user_api_keys",).values({
      id: crypto.randomUUID(),
      user_id: "byo-user-anthropic",
      provider_name: "sm-cov-byo-anthropic",
      api_key_encrypted: await encryptValue("sk-byo-secret", secret,),
    },).execute();

    const config = emptyConfig();
    config.byoKey = { enabled: true, encryptionKey: secret, } as Config["byoKey"];
    config.generation.providers.anthropic = {
      name: "sm-cov-byo-anthropic",
      label: "Anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "m",
      timeout: 1000,
      retries: 0,
      allowUserApiKey: false,
      models: {},
    };

    const resolved = await resolveProvider({
      provider: "sm-cov-byo-anthropic",
      model: "m",
      userId: "byo-user-anthropic",
      config,
      db: testDb,
    },);

    expect(resolved.resolvedApiKey,).toBeUndefined();
  });

  test("refuses to fall back to the server key when BYO decryption fails", async () => {
    registerMock("sm-cov-byo-b",);
    const secret = "sm-cov-test-secret-key";
    await testDb.insertInto("users",).values({
      id: "byo-user-broken",
      username: "byo-user-broken",
      display_name: "Broken BYO",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    await testDb.insertInto("user_api_keys",).values({
      id: crypto.randomUUID(),
      user_id: "byo-user-broken",
      provider_name: "sm-cov-byo-b",
      api_key_encrypted: "not-valid-ciphertext",
    },).execute();

    const config = emptyConfig();
    config.byoKey = { enabled: true, encryptionKey: secret, } as Config["byoKey"];
    // The request must fail instead of silently billing the server key:
    // falling back would charge the operator for a key the caller owns.
    await expect(
      resolveProvider({
        provider: "sm-cov-byo-b",
        model: "m",
        userId: "byo-user-broken",
        config,
        db: testDb,
      },),
    ).rejects.toThrow(ByoKeyDecryptError,);
  });
});

describe("initializeProviders", () => {
  test("registers configured instances and skips repeats", () => {
    const config = emptyConfig();
    config.generation.providers.openaiCompatible = [
      {
        name: "sm-cov-init-a",
        label: "Init A",
        baseUrl: "http://localhost:8080/v1",
        model: "init-model",
        timeout: 1000,
        retries: 0,
        allowUserApiKey: false,
        models: {},
      },
    ];

    expect(getProvider("sm-cov-init-a",),).toBeUndefined();
    initializeProviders(config,);
    expect(getProvider("sm-cov-init-a",),).toBeDefined();
    // Second run takes the already-registered fast path.
    initializeProviders(config,);
    expect(getProvider("sm-cov-init-a",),).toBeDefined();
  });
});

describe("buildFailoverList — routing decision observability", () => {
  test("records consulted decision with winner and metadata when enabled", () => {
    clearRoutingDecisions();
    process.env[ROUTING_DECISION_OBSERVABILITY_ENV] = "1";
    try {
      registerPriced("sm-cov-dr-a", 0.03,);
      registerPriced("sm-cov-dr-b", 0.01,);
      const config = routingConfig("cheapest", ["sm-cov-dr-b",],);

      const names = buildFailoverList("sm-cov-dr-a", config, TURN,).map((e,) => e.name);
      expect(names,).toEqual(["sm-cov-dr-b", "sm-cov-dr-a",],);

      const records = getRoutingDecisions();
      expect(records.length,).toBe(1,);
      expect(records[0]?.source,).toBe("generation-failover",);
      expect(records[0]?.taskType,).toBe("interactive-turn",);
      expect(records[0]?.winner,).toBe("sm-cov-dr-b",);
      expect(records[0]?.outcome,).toBe("selected",);
      expect(records[0]?.candidates.map((c,) => c.id),).toEqual(["sm-cov-dr-a", "sm-cov-dr-b",],);
      expect(records[0]?.skips,).toEqual([],);
      expect(JSON.stringify(records[0],),).not.toContain("prompt",);
    } finally {
      clearRoutingDecisions();
      delete process.env[ROUTING_DECISION_OBSERVABILITY_ENV];
    }
  });

  test("records not-consulted case minimally when enabled", () => {
    clearRoutingDecisions();
    process.env[ROUTING_DECISION_OBSERVABILITY_ENV] = "1";
    try {
      registerPriced("sm-cov-dr2-a", 0.01,);
      registerPriced("sm-cov-dr2-b", 0.02,);
      const config = routingConfig("capability-match", ["sm-cov-dr2-b",],);

      // A harness (programming) signal carries no urgency default and no
      // reordering policy applies, so the router is not consulted.
      const names = buildFailoverList("sm-cov-dr2-a", config, { taskType: "harness", },).map((e,) => e.name);
      expect(names,).toEqual(["sm-cov-dr2-a", "sm-cov-dr2-b",],);

      const records = getRoutingDecisions();
      expect(records.length,).toBe(1,);
      expect(records[0]?.outcome,).toBe("not-consulted",);
      expect(records[0]?.policySource,).toBe("not-consulted",);
      expect(records[0]?.winner,).toBe("sm-cov-dr2-a",);
    } finally {
      clearRoutingDecisions();
      delete process.env[ROUTING_DECISION_OBSERVABILITY_ENV];
    }
  });

  test("default off records nothing", () => {
    clearRoutingDecisions();
    delete process.env[ROUTING_DECISION_OBSERVABILITY_ENV];
    registerPriced("sm-cov-dr3-a", 0.03,);
    registerPriced("sm-cov-dr3-b", 0.01,);
    const config = routingConfig("cheapest", ["sm-cov-dr3-b",],);

    buildFailoverList("sm-cov-dr3-a", config, TURN,);
    expect(getRoutingDecisions(),).toEqual([],);
  });
});

describe("buildFailoverList — request constraints", () => {
  test("signal deny-list excludes the primary and consults the router by default", () => {
    registerPriced("sm-cov-rc-a", 0.01,);
    registerPriced("sm-cov-rc-b", 0.02,);
    const config = routingConfig("capability-match", ["sm-cov-rc-b",],);
    const signal: TaskSignal = { ...TURN, denyProviders: ["sm-cov-rc-a",], };

    const names = buildFailoverList("sm-cov-rc-a", config, signal,).map((e,) => e.name);
    expect(names,).toEqual(["sm-cov-rc-b",],);
  });

  test("fails closed with empty list and records the reason when constraints exclude all", () => {
    clearRoutingDecisions();
    process.env[ROUTING_DECISION_OBSERVABILITY_ENV] = "1";
    try {
      registerPriced("sm-cov-rc2-a", 0.01,);
      registerPriced("sm-cov-rc2-b", 0.02,);
      const config = routingConfig("capability-match", ["sm-cov-rc2-b",],);
      const signal: TaskSignal = { ...TURN, allowProviders: ["sm-cov-none",], };

      expect(buildFailoverList("sm-cov-rc2-a", config, signal,),).toEqual([],);

      const records = getRoutingDecisions();
      expect(records.length,).toBe(1,);
      expect(records[0]?.outcome,).toBe("empty",);
      expect(records[0]?.policySource,).toBe("request-constraints",);
      expect(records[0]?.winner,).toBeUndefined();
      expect(records[0]?.skips,).toEqual([
        { id: "sm-cov-rc2-a", reason: "provider_not_allowed", },
        { id: "sm-cov-rc2-b", reason: "provider_not_allowed", },
      ],);
    } finally {
      clearRoutingDecisions();
      delete process.env[ROUTING_DECISION_OBSERVABILITY_ENV];
    }
  });

  test("config-only deny-list with no signal excludes the provider", () => {
    registerPriced("sm-cov-rc3-a", 0.01,);
    registerPriced("sm-cov-rc3-b", 0.02,);
    const config = routingConfig("capability-match", ["sm-cov-rc3-b",],);
    config.generation.routing = { strategy: "capability-match", denyProviders: ["sm-cov-rc3-a",], };

    const names = buildFailoverList("sm-cov-rc3-a", config,).map((e,) => e.name);
    expect(names,).toEqual(["sm-cov-rc3-b",],);
  });

  test("config-only constraints with no signal fail closed when all are excluded", () => {
    registerPriced("sm-cov-rc4-a", 0.01,);
    registerPriced("sm-cov-rc4-b", 0.02,);
    const config = routingConfig("capability-match", ["sm-cov-rc4-b",],);
    config.generation.routing = {
      strategy: "capability-match",
      allowProviders: ["sm-cov-none",],
    };

    expect(buildFailoverList("sm-cov-rc4-a", config,),).toEqual([],);
  });

  test("records request-constraint policy source when constraints are signal-only", () => {
    clearRoutingDecisions();
    process.env[ROUTING_DECISION_OBSERVABILITY_ENV] = "1";
    try {
      registerPriced("sm-cov-rc5-a", 0.01,);
      const signal: TaskSignal = { ...TURN, allowProviders: ["sm-cov-none",], };

      expect(buildFailoverList("sm-cov-rc5-a", undefined, signal,),).toEqual([],);

      const records = getRoutingDecisions();
      expect(records.length,).toBe(1,);
      expect(records[0]?.policySource,).toBe("request-constraints",);
    } finally {
      clearRoutingDecisions();
      delete process.env[ROUTING_DECISION_OBSERVABILITY_ENV];
    }
  });
});
