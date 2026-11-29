/**
 * Tests for provider-health cache service (scan, cache, summary helpers).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test, } from "bun:test";
import { createLogger, } from "../logger";
import { describeOrSkipStrict, STRICTLY_ISOLATED, } from "../test-utils/isolate-only";

import type { ModelInfo, } from "../generation/providers/types";
import {
  getHealthCache,
  getProviderHealth,
  getUnhealthyProviders,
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
