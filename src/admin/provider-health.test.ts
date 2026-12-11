/**
 * Tests for provider-health cache service (scan, cache, summary helpers).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test, } from "bun:test";
import { createLogger, } from "../logger";
import { describeOrSkipStrict, STRICTLY_ISOLATED, } from "../test-utils/isolate-only";

import { registerProvider, unregisterProvider, } from "../generation/providers/registry";
import type { ModelInfo, } from "../generation/providers/types";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  getHealthCache,
  getProviderHealth,
  getUnhealthyProviders,
  getWatchdogHealth,
  hasLlmCapableModel,
  hasUnhealthyProviders,
  providerToSummary,
  resetHealthCache,
  scanAllProviders,
} from "./provider-health";

const healthyProvider = {
  name: "healthy-prov",
  capabilities: { label: "Healthy", supports: [], },
  healthCheck: async () => ({ status: "ok" as const, latencyMs: 12, }),
  listModels: async () => ["m1", "m2",],
} as never;

// Pure kind-filter helper: runs unconditionally (no registry stubs needed).
describe("hasLlmCapableModel", () => {
  const entry = (kind: string | undefined,): ModelInfo => ({
    id: "m",
    ...(kind === undefined ? {} : { raw: { kind, }, }),
  });

  test("sd-only catalog has no LLM-capable entry", () => {
    expect(hasLlmCapableModel([entry("sd",), entry("vae",),],),).toBe(false,);
  });

  test("mixed catalog with an llm entry is chat-capable", () => {
    expect(hasLlmCapableModel([entry("sd",), entry("llm",),],),).toBe(true,);
  });

  test("llm-only catalog is chat-capable", () => {
    expect(hasLlmCapableModel([entry("llm",),],),).toBe(true,);
  });

  test("entries without a reported kind are assumed LLM-capable", () => {
    expect(hasLlmCapableModel([entry(undefined,),],),).toBe(true,);
  });

  test("an empty listing carries no kind signal", () => {
    expect(hasLlmCapableModel([],),).toBe(true,);
  });
});

// Coverage mode (non-strict): the mock.module stub below does not apply, so
// exercise scanAllProviders against the real registry with uniquely-named
// fakes. Skipped under test:unit, where the strict suite owns the registry.
(STRICTLY_ISOLATED ? describe.skip : describe)("scanAllProviders (live registry)", () => {
  const LIVE = ["cov-scan-healthy", "cov-scan-sick", "cov-scan-throwing",] as const;

  beforeAll(() => {
    createLogger({ level: "warn", },);
  },);

  beforeEach(() => {
    resetHealthCache();
    for (const name of LIVE) { unregisterProvider(name,); }
    registerProvider(LIVE[0], healthyProvider,);
    registerProvider(LIVE[1], sickProvider,);
    registerProvider(LIVE[2], throwingProvider,);
  },);

  afterAll(() => {
    for (const name of LIVE) { unregisterProvider(name,); }
    resetHealthCache();
  },);

  test("reports healthy and unreachable providers and populates the cache", async () => {
    const results = await scanAllProviders();
    const byName = new Map(results.map((r,) => [r.name, r,]),);
    expect(byName.get(LIVE[0],)?.status,).toBe("healthy",);
    expect(byName.get(LIVE[0],)?.latencyMs,).toBe(12,);
    expect(byName.get(LIVE[1],)?.status,).toBe("unreachable",);
    expect(byName.get(LIVE[1],)?.error,).toBe("boom",);
    expect(byName.get(LIVE[2],)?.status,).toBe("unreachable",);
    expect(byName.get(LIVE[2],)?.error,).toContain("kaboom",);
    expect(byName.get(LIVE[2],)?.models,).toEqual([],);
    expect(getHealthCache().length,).toBeGreaterThanOrEqual(3,);
    expect(getProviderHealth(LIVE[0],)?.status,).toBe("healthy",);
    expect(getProviderHealth("cov-scan-missing",),).toBeUndefined();
    expect(hasUnhealthyProviders(),).toBe(true,);
    const bad = getUnhealthyProviders();
    expect(bad,).toContain(LIVE[1],);
    expect(bad,).toContain(LIVE[2],);
    expect(providerToSummary(byName.get(LIVE[0],)!,).modelCount,).toBe(2,);
  });

  test("all-healthy fleet takes the no-warning path", async () => {
    unregisterProvider(LIVE[1],);
    unregisterProvider(LIVE[2],);
    const results = await scanAllProviders();
    expect(results.find((r,) => r.name === LIVE[0])?.status,).toBe("healthy",);
    expect(hasUnhealthyProviders(),).toBe(false,);
    expect(getUnhealthyProviders(),).toEqual([],);
  });

  test("persists discovered models to the capabilities registry", async () => {
    const { db, sqlite, } = await createTestDb();
    const GOOD = "cov-scan-db-good";
    try {
      registerProvider(GOOD, {
        capabilities: { label: "Db Good", supports: [], },
        healthCheck: async () => ({ status: "ok" as const, latencyMs: 3, }),
        listModels: async () => [{ id: "cov-db-model-1", },],
      } as never,);

      const results = await scanAllProviders(db,);
      expect(results.find((r,) => r.name === GOOD)?.status,).toBe("healthy",);
      const rows = await db.selectFrom("model_capabilities",).selectAll().execute();
      expect(rows.some((row,) => row.provider_id === GOOD),).toBe(true,);
    } finally {
      unregisterProvider(GOOD,);
      sqlite.close();
    }
  });

  test("reads the newest watchdog transition, or null when absent", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      expect(await getWatchdogHealth(db,),).toBeNull();
      await db.insertInto("watchdog_events",).values({
        event_kind: "probe",
        decision_kind: "kill",
        at_ms: Date.now(),
        reason: "secret-upstream-detail",
        misses: null,
        crashes: null,
      },).execute();

      const direct = await getWatchdogHealth(db,);
      expect(direct?.name,).toBe("watchdog",);
      expect(direct?.status,).toBe("unhealthy",);
      expect(direct?.lastDecision,).toBe("kill",);
      expect(direct?.lastEventAgeMs,).toBeGreaterThanOrEqual(0,);
      expect(direct,).not.toHaveProperty("reason",);
    } finally {
      sqlite.close();
    }
  });

  test("closed database fails the upsert into the caught warning path", async () => {
    const { db, sqlite, } = await createTestDb();
    const FAIL = "cov-scan-db-fail";
    registerProvider(FAIL, healthyProvider,);
    sqlite.close();
    try {
      const results = await scanAllProviders(db,);
      expect(results.find((r,) => r.name === FAIL)?.status,).toBe("healthy",);
    } finally {
      unregisterProvider(FAIL,);
    }
  });
},);

const sickProvider = {
  name: "sick-prov",
  capabilities: { label: "Sick", supports: [], },
  healthCheck: async () => ({ status: "down" as const, error: "boom", }),
  listModels: async () => [],
} as never;

const throwingProvider = {
  name: "throw-prov",
  capabilities: { label: "Throws", supports: [], },
  healthCheck: async () => {
    throw new Error("kaboom",);
  },
  listModels: async () => {
    throw new Error("models fail",);
  },
} as never;

// STRICTLY_ISOLATED only: this stub pins listProviders/getProvider to fixed
// fakes, which poisons every later file in a shared process (registry reads
// split-brain). Under test:coverage the suite skips and the real registry
// serves all consumers.
if (STRICTLY_ISOLATED) {
  mock.module("../generation/providers/registry", () => ({
    listProviders: () => [
      { name: "healthy-prov", capabilities: { label: "Healthy", supports: [], }, },
      { name: "sick-prov", capabilities: { label: "Sick", supports: [], }, },
      { name: "throw-prov", capabilities: { label: "Throws", supports: [], }, },
      { name: "ghost-prov", capabilities: { label: "Ghost", supports: [], }, },
    ],
    getProvider: (name: string,) => {
      if (name === "healthy-prov") { return healthyProvider; }
      if (name === "sick-prov") { return sickProvider; }
      if (name === "throw-prov") { return throwingProvider; }
      return;
    },
  }),);
}

describeOrSkipStrict("provider-health", () => {
  beforeAll(() => {
    createLogger({ level: "warn", },);
  },);

  beforeEach(() => {
    resetHealthCache();
  },);

  afterAll(() => {
    resetHealthCache();
  },);

  describeOrSkipStrict("scanAllProviders", () => {
    test("reports healthy, unreachable, error and missing providers", async () => {
      const results = await scanAllProviders();
      const byName = new Map(results.map(r => [r.name, r,]),);
      expect(results,).toHaveLength(4,);
      expect(byName.get("healthy-prov",)!.status,).toBe("healthy",);
      expect(byName.get("healthy-prov",)!.models,).toEqual(["m1" as never, "m2" as never,],);
      expect(byName.get("healthy-prov",)!.latencyMs,).toBe(12,);
      expect(byName.get("sick-prov",)!.status,).toBe("unreachable",);
      expect(byName.get("sick-prov",)!.error,).toBe("boom",);
      expect(byName.get("throw-prov",)!.status,).toBe("unreachable",);
      expect(byName.get("ghost-prov",)!.status,).toBe("error",);
      expect(byName.get("ghost-prov",)!.error,).toContain("Provider not found in registry",);
    });
  },);

  describeOrSkipStrict("cache accessors", () => {
    beforeEach(async () => {
      await scanAllProviders();
    },);

    test("getHealthCache returns the last scan", async () => {
      const cache = getHealthCache();
      expect(cache,).toHaveLength(4,);
    });

    test("getProviderHealth finds provider by name", () => {
      expect(getProviderHealth("healthy-prov",)!.status,).toBe("healthy",);
      expect(getProviderHealth("nope",),).toBeUndefined();
    });

    test("hasUnhealthyProviders and getUnhealthyProviders", () => {
      expect(hasUnhealthyProviders(),).toBe(true,);
      const bad = getUnhealthyProviders();
      expect(bad,).not.toContain("healthy-prov",);
      expect(bad,).toContain("sick-prov",);
      expect(bad,).toContain("throw-prov",);
      expect(bad,).toContain("ghost-prov",);
    });
  },);

  describeOrSkipStrict("providerToSummary", () => {
    test("serializes health status", () => {
      const summary = providerToSummary({
        name: "healthy-prov",
        label: "Healthy",
        status: "healthy",
        models: ["m1" as never,],
        latencyMs: 5,
        lastChecked: "t",
      },);

      expect(summary,).toEqual({
        name: "healthy-prov",
        label: "Healthy",
        status: "healthy",
        modelCount: 1,
        latencyMs: 5,
        error: undefined,
      },);
    });
  },);
},);
