// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Unit tests for harness model discovery + capability enrichment
 * (TASK-model-discovery-capability-enrichment): live profiles report
 * harness-source ids, unprobed/failed profiles degrade to static config,
 * one profile's failure never affects the others, and enrichment merges
 * the static capability table by the `provider/id` prefix — read-only.
 *
 * Resource contract (parallel-safe): the runtime is the per-test composed
 * singleton, reset in beforeEach AND afterEach via resetHarnessRuntime;
 * the DB is a per-file in-memory fixture (createTestDb/destroyTestDb) whose
 * rows are dropped in beforeEach AND afterEach (resetTestDb), so no test's
 * capability rows reach a sibling; the adapters are in-memory fakes. The
 * provider registry is process-global, so the one case that needs a published
 * price owns a provider named for that case and unregisters it in the case's
 * finally. No ports, no sleeps, no fixed paths — order-independent under the
 * parallel runner.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import { upsertModelCapabilities, } from "../../admin/model-capabilities";
import { type AcpProfileConfig, } from "../../config/schema/harness";
import { registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import type { LLMProvider, } from "../../generation/providers/types";
import { ModelRouter, type RoutableModel, } from "../../generation/routing/router";
import { INTERACTIVE_TURN, } from "../../generation/routing/task-signal";
import { createTestDb, destroyTestDb, resetTestDb, type TestDb, } from "../../test-utils/create-test-db";
import type { HarnessAcpAdapter, HarnessAdapterFactory, } from "./adapter-types";
import { HarnessAcpError, } from "./adapter-types";
import { fakeAdapter, fakeFactory, } from "./fakes";
import {
  discoverHarnessModels,
  type HarnessModelEntry,
  listedHarnessModels,
  NO_LIVE_CONNECTION_REASON,
  publishedCost,
  staticHarnessModels,
  toRoutableCandidates,
} from "./model-discovery";
import { getHarnessRuntime, initHarnessRuntime, resetHarnessRuntime, } from "./runtime";

let fixture: TestDb;

beforeAll(async () => {
  fixture = await createTestDb();
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

beforeEach(() => {
  resetHarnessRuntime();
  resetTestDb(fixture.sqlite,);
},);

afterEach(() => {
  resetHarnessRuntime();
  resetTestDb(fixture.sqlite,);
},);

const LIVE: AcpProfileConfig = {
  name: "p",
  command: ["fake", "p",],
  fs: false,
  tiers: { fast: { model: "zai/glm-4.6", capabilities: ["tools",], }, },
  sandboxRoot: process.cwd(),
};

const IDLE: AcpProfileConfig = {
  name: "q",
  command: ["fake", "q",],
  fs: false,
  harness: "opencode",
  tiers: {
    good: { model: "q/good", capabilities: ["thinking",], },
    fast: { model: "q/fast", capabilities: ["tools",], },
  },
  sandboxRoot: process.cwd(),
};

const BROKEN: AcpProfileConfig = {
  name: "r",
  command: ["fake", "r",],
  fs: false,
  tiers: { fast: { model: "r/fast", capabilities: ["tools",], }, },
  sandboxRoot: process.cwd(),
};

/**
 * An adapter whose listing succeeds exactly once (the probe) and rejects
 * afterwards — a live connection whose enumerateModels surface broke.
 */
function listingBreaksAfterProbe(models: string[],): HarnessAcpAdapter {
  const base = fakeAdapter({ models, },).adapter;
  let listings = 0;
  return {
    ...base,
    enumerateModels: () => {
      listings += 1;
      if (listings > 1) {
        return Promise.reject(new HarnessAcpError("model", "listing boom",),);
      }

      return base.enumerateModels();
    },
  };
}

/** Compose a runtime over the given profiles with the given factory and probe a subset. */
async function compose(options: {
  profiles: AcpProfileConfig[];
  factory: HarnessAdapterFactory;
  probe: string[];
},): Promise<void> {
  initHarnessRuntime({ enabled: true, profiles: options.profiles, }, options.factory,);
  for (const name of options.probe) {
    await getHarnessRuntime()?.registry.ensureProbed(name,);
  }
}

describe("discoverHarnessModels", () => {
  it("a live profile reports harness-source ids, deduplicated", async () => {
    const { factory, } = fakeFactory({ p: { models: ["zai/glm-4.6", "zai/glm-4.6", "other/x",], }, },);
    await compose({ profiles: [LIVE,], factory, probe: ["p",], },);

    const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(result,).toHaveLength(1,);
    expect(result[0]?.profile,).toBe("p",);
    expect(result[0]?.harness,).toBe("omp",);
    expect(result[0]?.models,).toEqual([
      {
        source: "harness",
        profile: "p",
        harness: "omp",
        model: "zai/glm-4.6",
        capabilities: null,
        flavor: "omp",
        free: null,
        discoveredAt: expect.any(Number,),
        observedAt: expect.any(String,),
        evidenceUrl: null,
      },
      {
        source: "harness",
        profile: "p",
        harness: "omp",
        model: "other/x",
        capabilities: null,
        flavor: "omp",
        free: null,
        discoveredAt: expect.any(Number,),
        observedAt: expect.any(String,),
        evidenceUrl: null,
      },
    ],);
  });

  it("a profile without a live connection reports its static tier config", async () => {
    const { factory, } = fakeFactory({ p: { models: ["zai/glm-4.6",], }, },);
    await compose({ profiles: [LIVE, IDLE,], factory, probe: ["p",], },);

    const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(result,).toHaveLength(2,);
    expect(result[1]?.profile,).toBe("q",);
    expect(result[1]?.harness,).toBe("opencode",);
    expect(result[1]?.models,).toEqual([
      {
        source: "static",
        profile: "q",
        harness: "opencode",
        model: "q/good",
        reason: NO_LIVE_CONNECTION_REASON,
        capabilities: null,
        flavor: "opencode",
        free: null,
        observedAt: null,
        evidenceUrl: null,
      },
      {
        source: "static",
        profile: "q",
        harness: "opencode",
        model: "q/fast",
        reason: NO_LIVE_CONNECTION_REASON,
        capabilities: null,
        flavor: "opencode",
        free: null,
        observedAt: null,
        evidenceUrl: null,
      },
    ],);
  });

  it("a failed listing on a live connection degrades that profile to static", async () => {
    const factory = (): Promise<HarnessAcpAdapter> => Promise.resolve(listingBreaksAfterProbe(["zai/glm-4.6",],),);
    await compose({ profiles: [LIVE,], factory, probe: ["p",], },);

    const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(result[0]?.models,).toEqual([
      {
        source: "static",
        profile: "p",
        harness: "omp",
        model: "zai/glm-4.6",
        reason: "listing boom",
        capabilities: null,
        flavor: "omp",
        free: null,
        observedAt: null,
        evidenceUrl: null,
      },
    ],);
  });

  it("one profile's probe failure leaves the other profiles unaffected", async () => {
    const { factory, } = fakeFactory({ p: { models: ["zai/glm-4.6",], }, r: { models: [], failProbe: true, }, },);
    await compose({ profiles: [LIVE, BROKEN,], factory, probe: ["p", "r",], },);

    const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(result[0]?.models,).toEqual([
      {
        source: "harness",
        profile: "p",
        harness: "omp",
        model: "zai/glm-4.6",
        capabilities: null,
        flavor: "omp",
        free: null,
        discoveredAt: expect.any(Number,),
        observedAt: expect.any(String,),
        evidenceUrl: null,
      },
    ],);

    expect(result[1]?.models,).toEqual([
      {
        source: "static",
        profile: "r",
        harness: "omp",
        model: "r/fast",
        reason: NO_LIVE_CONNECTION_REASON,
        capabilities: null,
        flavor: "omp",
        free: null,
        observedAt: null,
        evidenceUrl: null,
      },
    ],);
  });

  it("enrichment merges the static capability table by the provider/id prefix", async () => {
    await upsertModelCapabilities(fixture.db, "zai", [
      {
        id: "glm-4.6",
        contextWindow: 131072,
        maxOutput: 16384,
        modalities: ["text", "image",],
        toolCalling: true,
        thinking: true,
      },
    ],);

    const { factory, } = fakeFactory({ p: { models: ["zai/glm-4.6",], }, },);
    await compose({ profiles: [LIVE,], factory, probe: ["p",], },);

    const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(result[0]?.models[0]?.capabilities,).toEqual({
      contextWindow: 131072,
      maxOutput: 16384,
      supportsTools: true,
      supportsVision: true,
      supportsThinking: true,
      modalities: ["text", "image",],
    },);
  });

  it("a prefix-less model id keys enrichment on the profile's flavor", async () => {
    await upsertModelCapabilities(fixture.db, "omp", [
      { id: "bare", contextWindow: 8192, modalities: ["text",], toolCalling: false, },
    ],);

    const { factory, } = fakeFactory({ p: { models: ["bare",], }, },);
    await compose({ profiles: [LIVE,], factory, probe: ["p",], },);

    const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(result[0]?.models[0]?.capabilities,).toEqual({
      contextWindow: 8192,
      maxOutput: null,
      supportsTools: false,
      supportsVision: false,
      supportsThinking: false,
      modalities: ["text",],
    },);
  });

  it("a model the capability table does not know enriches to null", async () => {
    const { factory, } = fakeFactory({ p: { models: ["unknown/model",], }, },);
    await compose({ profiles: [LIVE,], factory, probe: ["p",], },);

    const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(result[0]?.models[0]?.capabilities,).toBeNull();
  });

  it("discovery never spawns: an unprobed runtime reports static config for every profile", async () => {
    const spawned: string[] = [];
    const factory: HarnessAdapterFactory = (profile,) => {
      spawned.push(profile,);
      return Promise.reject(new HarnessAcpError("spawn", "must never be called",),);
    };

    initHarnessRuntime({ enabled: true, profiles: [LIVE, IDLE,], }, factory,);

    const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(spawned,).toEqual([],);
    expect(result.every((profile,) => profile.models.every((model,) => model.source === "static")),).toBe(true,);
  });

  it("exposes UNKNOWN free facts by default and resolves injected harness-live evidence", async () => {
    const { factory, } = fakeFactory({ q: { models: ["opencode/zen-free",], }, },);
    await compose({ profiles: [IDLE,], factory, probe: ["q",], },);

    const now = "2026-12-05T12:00:00.000Z";
    const observedAt = "2026-12-05T11:59:00.000Z";
    const result = await discoverHarnessModels({
      runtime: getHarnessRuntime()!,
      db: fixture.db,
      now,
      observations: [{
        model: "opencode/zen-free",
        flavor: "opencode",
        profile: "q",
        source: "harness",
        free: true,
        observedAt,
        evidenceUrl: "https://opencode.ai/docs/zen",
      },],
    },);

    expect(result[0]?.models[0],).toMatchObject({
      source: "harness",
      model: "opencode/zen-free",
      flavor: "opencode",
      harness: "opencode",
      free: true,
      observedAt,
      evidenceUrl: "https://opencode.ai/docs/zen",
    },);

    const plain = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(plain[0]?.models[0],).toMatchObject({
      free: null,
      observedAt: expect.any(String,),
      evidenceUrl: null,
    },);
  });

  it("live advertised ids take free truth from published cost; static rows stay unknown", async () => {
    const free = "discovery-live-free-cost";
    const paid = "discovery-live-paid-cost";
    registerProvider(free, {
      capabilities: { label: free, costPer1kTokens: 0, },
    } as unknown as LLMProvider,);

    registerProvider(paid, {
      capabilities: { label: paid, costPer1kTokens: 2, },
    } as unknown as LLMProvider,);

    try {
      const liveProfile: AcpProfileConfig = {
        name: "live-cost",
        command: ["fake", "live-cost",],
        sandboxRoot: process.cwd(),
        tiers: { fast: { model: `${free}/model`, capabilities: [], }, },
      };

      const staticProfile: AcpProfileConfig = {
        name: "static-cost",
        command: ["fake", "static-cost",],
        sandboxRoot: process.cwd(),
        tiers: { fast: { model: `${free}/model`, capabilities: [], }, },
      };

      const { factory, } = fakeFactory({
        "live-cost": { models: [`${free}/model`, `${paid}/model`,], },
      },);

      await compose({ profiles: [liveProfile, staticProfile,], factory, probe: ["live-cost",], },);

      const result = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
      const live = result.find((entry,) => entry.profile === "live-cost")?.models;
      expect(live?.map((entry,) => entry.free),).toEqual([true, false,],);
      expect(live?.every((entry,) => entry.source === "harness" && entry.observedAt !== null),).toBe(true,);

      const staticRow = result.find((entry,) => entry.profile === "static-cost")?.models[0];
      expect(staticRow,).toMatchObject({ source: "static", free: null, observedAt: null, },);
    } finally {
      unregisterProvider(free,);
      unregisterProvider(paid,);
    }
  });
});

describe("staticHarnessModels", () => {
  it("an unknown profile yields no entries", () => {
    expect(staticHarnessModels({ profile: undefined, name: "ghost", reason: "any", },),).toEqual([],);
  });

  it("deduplicates tier models that share an id", () => {
    const shared: AcpProfileConfig = {
      name: "s",
      command: ["fake", "s",],
      tiers: { good: { model: "same/id", capabilities: [], }, fast: { model: "same/id", capabilities: [], }, },
    };

    const entries = staticHarnessModels({ profile: shared, name: "s", reason: "any", },);
    expect(entries,).toHaveLength(1,);
    expect(entries[0]?.model,).toBe("same/id",);
  });
});

describe("listedHarnessModels", () => {
  it("drops empty ids and duplicates, tagging entries harness-source", () => {
    const profile: AcpProfileConfig = { name: "p", command: ["fake", "p",], tiers: {}, };
    const entries = listedHarnessModels({
      profile,
      models: ["zai/glm-4.6", "", "zai/glm-4.6", "other/x",],
      discoveredAt: 1_700_000_000_000,
    },);

    expect(entries.map((entry,) => entry.model),).toEqual(["zai/glm-4.6", "other/x",],);
    expect(entries[0],).toMatchObject({
      source: "harness",
      profile: "p",
      harness: "omp",
      discoveredAt: 1_700_000_000_000,
      capabilities: null,
      flavor: "omp",
      free: null,
      observedAt: null,
      evidenceUrl: null,
    },);
  });
});

describe("toRoutableCandidates", () => {
  it("projects enriched entries onto the shared router's candidate shape", () => {
    const entries: HarnessModelEntry[] = [
      {
        source: "harness",
        profile: "p",
        harness: "omp",
        model: "zai/glm-4.6",
        flavor: "omp",
        free: null,
        observedAt: null,
        evidenceUrl: null,
        capabilities: {
          contextWindow: 131072,
          maxOutput: 16384,
          supportsTools: true,
          supportsVision: true,
          supportsThinking: true,
          modalities: ["text", "image",],
        },
      },
      {
        source: "static",
        profile: "q",
        harness: "opencode",
        model: "q/fast",
        reason: NO_LIVE_CONNECTION_REASON,
        capabilities: null,
        flavor: "opencode",
        free: null,
        observedAt: null,
        evidenceUrl: null,
      },
    ];

    const candidates: RoutableModel[] = toRoutableCandidates(entries,);
    expect(candidates[0],).toEqual({
      name: "p",
      model: "zai/glm-4.6",
      capabilities: { tools: true, thinking: true, text: true, image: true, },
      contextWindow: 131072,
      maxOutputTokens: 16384,
    },);

    expect(candidates[1],).toEqual({ name: "q", model: "q/fast", capabilities: {}, },);
  });

  it("projects the provider registry's published price onto the candidate", () => {
    const provider = "discovery-published-price";
    registerProvider(provider, {
      capabilities: { label: provider, costPer1kTokens: 1.5, },
    } as unknown as LLMProvider,);

    try {
      const entries: HarnessModelEntry[] = [
        {
          source: "harness",
          profile: "p",
          harness: "omp",
          model: `${provider}/glm-4.6`,
          flavor: "omp",
          free: null,
          observedAt: null,
          evidenceUrl: null,
          capabilities: null,
        },
      ];

      const candidates: RoutableModel[] = toRoutableCandidates(entries,);
      expect(candidates[0]?.costPer1kTokens,).toBe(1.5,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("feeds ModelRouter.route: an explicit tools=false candidate is filtered out", () => {
    const entries: HarnessModelEntry[] = [
      {
        source: "harness",
        profile: "p",
        harness: "omp",
        model: "plain/model",
        flavor: "omp",
        free: null,
        observedAt: null,
        evidenceUrl: null,
        capabilities: {
          contextWindow: 8192,
          maxOutput: null,
          supportsTools: false,
          supportsVision: false,
          supportsThinking: false,
          modalities: ["text",],
        },
      },
      {
        source: "harness",
        profile: "p",
        harness: "omp",
        model: "zai/glm-4.6",
        flavor: "omp",
        free: null,
        observedAt: null,
        evidenceUrl: null,
        capabilities: {
          contextWindow: 131072,
          maxOutput: null,
          supportsTools: true,
          supportsVision: false,
          supportsThinking: false,
          modalities: ["text",],
        },
      },
    ];

    const router = new ModelRouter();
    const routed = router.route(
      { ...INTERACTIVE_TURN, requiresCapabilities: ["tools",], },
      toRoutableCandidates(entries,),
    );

    expect(routed.primary?.model,).toBe("zai/glm-4.6",);
    expect(routed.fallbacks,).toEqual([],);
  });
});

describe("discoverHarnessModels free-tier facts", () => {
  it("resolves an injected fresh harness observation and leaves default rows unknown", async () => {
    const { factory, } = fakeFactory({ q: { models: ["q/good",], }, },);
    await compose({ profiles: [IDLE,], factory, probe: ["q",], },);

    const now = "2026-12-05T12:00:00.000Z";
    const observedAt = "2026-12-05T11:59:00.000Z";
    const result = await discoverHarnessModels({
      runtime: getHarnessRuntime()!,
      db: fixture.db,
      now,
      observations: [{
        model: "q/good",
        flavor: "opencode",
        profile: "q",
        source: "harness",
        free: true,
        observedAt,
        evidenceUrl: "https://opencode.ai/docs/zen",
      },],
    },);

    expect(result[0]?.models[0],).toMatchObject({
      model: "q/good",
      flavor: "opencode",
      free: true,
      observedAt,
      evidenceUrl: "https://opencode.ai/docs/zen",
    },);

    // Drop the probed connection so the defaults half exercises the
    // no-live-connection path instead of re-listing the still-open probe.
    getHarnessRuntime()?.registry.closeAll();
    const plain = await discoverHarnessModels({ runtime: getHarnessRuntime()!, db: fixture.db, },);
    expect(plain[0]?.models[0],).toMatchObject({
      free: null,
      observedAt: null,
      evidenceUrl: null,
    },);
  });
});

describe("publishedCost", () => {
  it("rejects malformed ids and unknown prefixes", () => {
    expect(publishedCost("bare",),).toBeUndefined();
    expect(publishedCost("prefix/",),).toBeUndefined();
    expect(publishedCost("/model",),).toBeUndefined();
    expect(publishedCost("coverage-probe-unknown-xyz/model",),).toBeUndefined();
  });

  it("returns the registered provider price by prefix", () => {
    const name = "coverage-probe-price";
    registerProvider(name, { capabilities: { label: name, costPer1kTokens: 3, }, } as unknown as LLMProvider,);
    try {
      expect(publishedCost(`${name}/model`,),).toBe(3,);
    } finally {
      unregisterProvider(name,);
    }
  });
});
