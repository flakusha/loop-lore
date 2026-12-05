// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import {
  harnessAdminSettings,
  initHarnessAdminSettings,
  resetHarnessAdminSettings,
} from "./admin-settings";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import {
  compareCandidateCost,
  HARNESS_FREE_TIER_UNACKNOWLEDGED,
  HARNESS_MODEL_NOT_ALLOWED,
  HARNESS_TOS_UNACKNOWLEDGED,
  isConfiguredHarnessModel,
  ProfileSelector,
  type TurnCandidate,
  type TurnRequirement,
  HARNESS_MODEL_NOT_ADVERTISED,
} from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
import {
  clearRoutingDecisions,
  getRoutingDecisions,
  ROUTING_DECISION_OBSERVABILITY_ENV,
} from "../../generation/routing/decision-record";
import { type HonkboxModelsResult, } from "../honkbox/models";
import { ACP_AUTH_REQUIRED_REASON, } from "./acp-auth-required";
import { type FakeAdapterSpec, fakeFactory, } from "./fakes";
import {
  getHarnessSkipReasonCounts,
  resetHarnessSkipReasonCounters,
} from "./skip-reason-counters";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
import { registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import type { LLMProvider, } from "../../generation/providers/types";
import { setLimitHitEventsEnabled, } from "../../generation/routing/limit-hit";
import { createLogger, getLogger, type LogEntry, setGlobalLogger, } from "../../logger";
import type { PrognosisCandidate, } from "./budget-prognosis";
import { FREE_TIER_TTL_MS, } from "./free-tier";
import { FREE_TIER_TOS_VERSION, freeTierAckKey, } from "./free-tier-tos";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
import {
  HarnessAcpError,
  type HarnessAdapterFactory,
  HarnessAuthRequiredError,
  type HarnessUsageReport,
} from "./adapter-types";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * ProfileSelector tests: ordered rules (capability → limits → breaker →
 * cost) and failover rotation. In-memory fakes, injected clocks; each test
 * builds its own selector (parallel-safe).
 */
// Parallel-safety: the admin-settings singleton is process-shared and other
// files seed it; every case in THIS file starts from an UNSEEDED store so
// the file-config fallback governs, regardless of cross-file order.
/** Structured log entries; cleared before each limit-hit case. */
const logEntries: LogEntry[] = [];

/** Resolves when a limit-hit warn line reaches the capture transport. */
let nextLimitHit: PromiseWithResolvers<LogEntry> | null = null;

setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "info", },),);
getLogger().addTransport({
  name: "limit-hit-test-capture",
  write: async (entry: LogEntry,) => {
    logEntries.push(entry,);
    if (entry.message === "harness limit hit") { nextLimitHit?.resolve(entry,); }
  },
  flush: async () => {},
},);

beforeEach(() => {
  resetHarnessAdminSettings();
  resetHarnessSkipReasonCounters();
  clearRoutingDecisions();
  delete process.env[ROUTING_DECISION_OBSERVABILITY_ENV];
  setLimitHitEventsEnabled(false,);
},);

afterEach(() => {
  resetHarnessAdminSettings();
  resetHarnessSkipReasonCounters();
  clearRoutingDecisions();
  delete process.env[ROUTING_DECISION_OBSERVABILITY_ENV];
  setLimitHitEventsEnabled(false,);
},);

/** Build a profile config. */
function cfg(
  name: string,
  good: string,
  fast: string,
  extra: Partial<AcpProfileConfig> = {},
): AcpProfileConfig {
  return {
    name,
    command: ["fake", name,],
    tiers: {
      good: { model: good, capabilities: ["tools", "thinking",], },
      fast: { model: fast, capabilities: ["tools",], },
    },
    tosGrayzoneAcknowledged: true,
    ...extra,
  };
}

/** Build a selector over specs with an injectable ledger clock. */
function makeSelector(
  profiles: AcpProfileConfig[],
  specs: Parameters<typeof fakeFactory>[0],
  opts: {
    clock?: () => number;
    costs?: Map<string, number>;
    quality?: Map<string, number>;
    quotaPollTtlMs?: number;
    honkboxModels?: () => Promise<HonkboxModelsResult>;
    characteristics?: readonly GradingCharacteristicRow[];
    characteristicTieBreak?: boolean;
    characteristicNow?: number;
    ledger?: UsageLedger;
  } = {},
): {
  selector: ProfileSelector;
  factory: ReturnType<typeof fakeFactory>["factory"];
  logs: ReturnType<typeof fakeFactory>["logs"];
} {
  const { factory, logs, } = fakeFactory(specs,);
  const registry = new ProfileRegistry({ acp: { enabled: true, profiles, }, factory, },);
  const selector = new ProfileSelector(
    {
      registry,
      ledger: opts.ledger ?? new UsageLedger(opts.clock ?? ((): number => 1),),
      breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), opts.clock ?? ((): number => 1),),
    },
    {
      costPer1kTokens: opts.costs,
      qualityByModel: opts.quality,
      quotaPollTtlMs: opts.quotaPollTtlMs,
      clock: opts.clock,
      honkboxModels: opts.honkboxModels,
      characteristics: opts.characteristics,
      characteristicTieBreak: opts.characteristicTieBreak,
      characteristicNow: opts.characteristicNow,
    },
  );

  return { selector, factory, logs, };
}

/** Register one provider price; unique names keep each case isolated. */
function withCost(provider: string, cost: number,): void {
  registerProvider(provider, {
    capabilities: { label: provider, costPer1kTokens: cost, },
  } as unknown as LLMProvider,);
}

/** Exact access to the private fact builder; behaviour is exercised via select() too. */
interface FactsProbe {
  prognosisFacts(options: {
    candidate: TurnCandidate;
    discovered: Map<string, number>;
    advertised: readonly string[] | null;
  },): PrognosisCandidate;
}

/** Narrow the selector to its fact builder for free-truth assertions. */
function factsOf(selector: ProfileSelector,): FactsProbe {
  return selector as unknown as FactsProbe;
}
describe("ProfileSelector.select", () => {
  it("filters by capability (thinking requires a good tier)", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);
    const thinking = await selector.select({ taskType: "planning", needsCapabilities: ["thinking",], },);
    expect(thinking,).toEqual([{ profile: "p", tier: "good", model: "zai/glm", },],);
    const mechanical = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(mechanical,).toEqual([{ profile: "p", tier: "fast", model: "zai/flash", },],);
  });

  it("taskType maps planning/design/review to good, others to fast", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);
    for (const taskType of ["planning", "design", "review",]) {
      const picks = await selector.select({ taskType, needsCapabilities: [], },);
      expect(picks[0]?.tier,).toBe("good",);
    }

    const other = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(other[0]?.tier,).toBe("fast",);
  });

  it("skips profiles degraded by probe drift", async () => {
    const p = cfg("p", "zai/glm", "zai/gone",);
    const { selector, } = makeSelector([p,], { p: { models: ["zai/glm",], }, },);
    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toEqual([],);
  });

  it("skips profiles whose ledger limits are exhausted", async () => {
    let t = 10_000;
    const clock = (): number => t;
    const p = cfg("p", "zai/glm", "zai/flash", { limits: { rpm: 1, }, },);
    const { selector, factory, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, }, { clock, },);
    await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,);
    const second = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(second,).toEqual([],);
    t += 60_001;
    const after = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(after,).toHaveLength(1,);
  });

  it("folds a real exhausted quota report into the tier-0 ledger gate", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, } = makeSelector([p,], {
      p: {
        models: ["zai/glm", "zai/flash",],
        quotaSurface: "omp-ext",
        usageReports: [{
          providerId: "zai",
          status: "exhausted",
          remainingFraction: 0,
          resetsAt: "2099-01-01T00:00:00.000Z",
        },],
      },
    },);

    const requirement = { taskType: "mechanical", needsCapabilities: [], };
    expect(await selector.select(requirement,),).toEqual([],);
  });

  it("skips profiles with an open breaker", async () => {
    let t = 10_000;
    const clock = (): number => t;
    const p = cfg("p", "zai/glm", "zai/flash", { health: { maxConsecutiveFailures: 1, cooldownMs: 5_000, }, },);
    const { selector, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], failPrompt: "prompt", }, }, {
      clock,
    },);

    await expect(selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", fakeFactory({},).factory,),)
      .rejects.toThrow();

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(picks,).toEqual([],);
    t += 5_001;
    const recovered = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(recovered,).toHaveLength(1,);
  });

  it("admits local/api profiles (omp default) without an ack — ungated", async () => {
    const noAck = cfg("no-ack", "d/good", "d/fast", { tosGrayzoneAcknowledged: undefined, },);
    const ok = cfg("ok", "o/good", "o/fast",);
    const { selector, } = makeSelector([noAck, ok,], {
      "no-ack": { models: ["d/good", "d/fast",], },
      ok: { models: ["o/good", "o/fast",], },
    },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks.map((c,) => c.profile),).toEqual(["no-ack", "ok",],);
  });

  it("denies an unacknowledged subscription-backed profile (tos_unacknowledged)", async () => {
    const denied = cfg("denied", "d/good", "d/fast", {
      harness: "codex",
      tosGrayzoneAcknowledged: undefined,
    },);

    const ok = cfg("ok", "o/good", "o/fast",);
    const { selector, } = makeSelector([denied, ok,], {
      denied: { models: ["d/good", "d/fast",], },
      ok: { models: ["o/good", "o/fast",], },
    },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks.map((c,) => c.profile),).toEqual(["ok",],);
  });

  it("deny-by-default: a profile whose flavor has no ToS metadata is gated", async () => {
    const weird = cfg("weird", "w/good", "w/fast", {
      harness: "unknown-flavor" as unknown as AcpProfileConfig["harness"],
      tosGrayzoneAcknowledged: undefined,
    },);

    const { selector, } = makeSelector([weird,], { weird: { models: ["w/good", "w/fast",], }, },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toEqual([],);
  });

  it("runs an acknowledged profile through dispatch unchanged", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, factory, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);
    const turn = await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,);
    expect(turn.profile,).toBe("p",);
    expect(turn.result.text,).toBe("ok",);
  });

  it("cost tiebreak orders equal-capability candidates cheapest-first", async () => {
    const a = cfg("a", "a/good", "a/cheap",);
    const b = cfg("b", "b/good", "b/pricey",);
    const costs = new Map([["a/cheap", 0.1,], ["b/pricey", 9,],],);
    const { selector, } = makeSelector([a, b,], {
      a: { models: ["a/good", "a/cheap",], },
      b: { models: ["b/good", "b/pricey",], },
    }, { costs, },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks.map((c,) => c.profile),).toEqual(["a", "b",],);
  });
});

describe("ProfileSelector cost tiebreak", () => {
  it("never compares two unknown costs to NaN and ranks an unknown cost last", () => {
    // Two unknown costs used to compare `Infinity - Infinity` = NaN, and the
    // sort spec treats a NaN comparator result as +0: the tiebreak was inert.
    expect(compareCandidateCost(undefined, undefined,),).toBe(0,);
    expect(Number.isNaN(compareCandidateCost(undefined, undefined,),),).toBe(false,);
    expect(compareCandidateCost(1, undefined,),).toBeLessThan(0,);
    expect(compareCandidateCost(undefined, 1,),).toBeGreaterThan(0,);
    expect(compareCandidateCost(1, 2,),).toBeLessThan(0,);
    expect(compareCandidateCost(2, 1,),).toBeGreaterThan(0,);
    expect(compareCandidateCost(1, 1,),).toBe(0,);
  });

  it("a candidate with no known cost ranks last", async () => {
    const a = cfg("a", "a/good", "a/cheap",);
    const b = cfg("b", "b/good", "b/pricey",);
    const costs = new Map([["a/cheap", 0.1,],],);
    const { selector, } = makeSelector([a, b,], {
      a: { models: ["a/good", "a/cheap",], },
      b: { models: ["b/good", "b/pricey",], },
    }, { costs, },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks.map((c,) => c.profile),).toEqual(["a", "b",],);
  });
});

describe("ProfileSelector quota polling", () => {
  const req: TurnRequirement = { taskType: "mechanical", needsCapabilities: ["tools",], };

  it("blocks on an exhausted report and admits again after its reset", async () => {
    let t = 1_000;
    const reports: HarnessUsageReport[] = [{
      providerId: "zai",
      status: "exhausted",
      remainingFraction: 0,
      resetsAt: new Date(5000,).toISOString(),
    },];

    const { selector, } = makeSelector(
      [cfg("p", "zai/glm", "zai/flash",),],
      { p: { models: ["zai/glm", "zai/flash",], usageReports: reports, }, },
      { clock: (): number => t, },
    );

    expect(await selector.select(req,),).toEqual([],);
    t = 2000;
    expect(await selector.select(req,),).toEqual([],);
    t = 5001;
    expect(await selector.select(req,),).toHaveLength(1,);
  });

  it("preserves admission when no quota surface reports, without re-polling inside the TTL", async () => {
    const spec: FakeAdapterSpec = { models: ["zai/glm", "zai/flash",], usageReports: null, };
    const { selector, } = makeSelector([cfg("p", "zai/glm", "zai/flash",),], { p: spec, }, {
      clock: (): number => 1000,
    },);

    expect(await selector.select(req,),).toHaveLength(1,);
    spec.usageReports = [{
      providerId: "zai",
      status: "exhausted",
      remainingFraction: 0,
      resetsAt: new Date(9000,).toISOString(),
    },];

    expect(await selector.select(req,),).toHaveLength(1,);
  });

  it("polls on a breaker trip before the normal TTL elapses", async () => {
    let t = 1000;
    const spec: FakeAdapterSpec = {
      models: ["zai/glm", "zai/flash",],
      failPrompt: "prompt",
      usageReports: null,
    };

    const { selector, factory, } = makeSelector(
      [cfg("p", "zai/glm", "zai/flash", { health: { maxConsecutiveFailures: 1, cooldownMs: 10000, }, },),],
      { p: spec, },
      { clock: (): number => t, },
    );

    await expect(selector.runTurn(req, "hi", factory,),).rejects.toThrow();
    spec.failPrompt = undefined;
    spec.usageReports = [{
      providerId: "zai",
      status: "exhausted",
      remainingFraction: 0,
      resetsAt: new Date(9000,).toISOString(),
    },];

    expect(await selector.select(req,),).toEqual([],);
  });

  it("fetches quota reports once per TTL window during admission (BUG 11)", async () => {
    let t = 1000;
    let fetches = 0;
    const spec: FakeAdapterSpec = {
      models: ["zai/glm", "zai/flash",],
      get usageReports() {
        fetches += 1;
        return null;
      },
    };

    const { selector, } = makeSelector([cfg("p", "zai/glm", "zai/flash",),], { p: spec, }, {
      clock: (): number => t,
      quotaPollTtlMs: 60_000,
    },);

    expect(await selector.select(req,),).toHaveLength(1,);
    expect(fetches,).toBe(1,);
    t = 2000;
    expect(await selector.select(req,),).toHaveLength(1,);
    expect(fetches,).toBe(1,);
    t = 62_000;
    expect(await selector.select(req,),).toHaveLength(1,);
    expect(fetches,).toBe(2,);
  });
});

describe("ProfileSelector quality tiebreak", () => {
  const requirement: TurnRequirement = { taskType: "mechanical", needsCapabilities: ["tools",], };
  const specs = {
    a: { models: ["a/good", "a/cheap",], },
    b: { models: ["b/good", "b/pricey",], },
  };

  const profiles = [cfg("a", "a/good", "a/cheap",), cfg("b", "b/good", "b/pricey",),];
  const costs = new Map([["a/cheap", 1,], ["b/pricey", 1,],],);

  it("ranks a board-scored model above a prior-scored one when cost ties", async () => {
    const { selector, } = makeSelector(profiles, specs, {
      costs,
      quality: new Map([["pricey", 0.9,],],),
    },);

    const picks = await selector.select(requirement,);
    expect(picks.map((candidate,) => candidate.profile),).toEqual(["b", "a",],);
  });

  it("keeps input order when neither model has a board score", async () => {
    const { selector, } = makeSelector(profiles, specs, { costs, },);
    const picks = await selector.select(requirement,);
    expect(picks.map((candidate,) => candidate.profile),).toEqual(["a", "b",],);
  });

  it("setBoardScores reorders cost-tied candidates by board score", async () => {
    const { selector, } = makeSelector(profiles, specs, { costs, },);

    expect((await selector.select(requirement,)).map((candidate,) => candidate.profile),).toEqual(["a", "b",],);
    selector.setBoardScores(new Map([["pricey", 0.9,],],),);
    expect((await selector.select(requirement,)).map((candidate,) => candidate.profile),).toEqual(["b", "a",],);
  });
});

describe("ProfileSelector honkbox modality", () => {
  it("drops catalog models that cannot accept text and leaves unlisted models alone", async () => {
    const catalog: HonkboxModelsResult = {
      ok: true,
      models: [
        {
          id: "image-only",
          slug: "image-only",
          kind: "sd",
          modality: { input: ["image",], output: ["image",], },
        },
        {
          id: "text-ok",
          slug: "text-ok",
          kind: "llm",
          modality: { input: ["text",], output: ["text",], },
        },
      ],
    };

    const { selector, } = makeSelector(
      [cfg("a", "a/good", "image-only",), cfg("b", "b/good", "text-ok",), cfg("c", "c/good", "unlisted",),],
      {
        a: { models: ["image-only",], },
        b: { models: ["text-ok",], },
        c: { models: ["unlisted",], },
      },
      { honkboxModels: async () => catalog, },
    );

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks.map((candidate,) => candidate.profile),).toEqual(["b", "c",],);
  });
});

describe("ProfileSelector priority and model override", () => {
  it("positive priority prefers good, non-positive may keep fast", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const specs = { p: { models: ["zai/glm", "zai/flash",], }, };
    const { selector, } = makeSelector([p,], specs,);

    const urgent = await selector.select({
      taskType: "mechanical",
      needsCapabilities: [],
      priority: 2,
    },);

    expect(urgent[0],).toEqual({ profile: "p", tier: "good", model: "zai/glm", },);

    const routine = await selector.select({
      taskType: "planning",
      needsCapabilities: [],
      priority: -1,
    },);

    expect(routine[0]?.tier,).toBe("fast",);
  });

  it("cost tiebreak still orders urgent candidates cheapest-first", async () => {
    const a = cfg("a", "a/good", "a/cheap",);
    const b = cfg("b", "b/good", "b/pricey",);
    const costs = new Map([["a/good", 0.1,], ["b/good", 9,],],);
    const { selector, } = makeSelector([a, b,], {
      a: { models: ["a/good", "a/cheap",], },
      b: { models: ["b/good", "b/pricey",], },
    }, { costs, },);

    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: [],
      priority: 2,
    },);

    expect(picks.map((candidate,) => candidate.tier),).toEqual(["good", "good", "fast", "fast",],);
    expect(picks.slice(0, 2,).map((candidate,) => candidate.profile),).toEqual(["a", "b",],);
  });

  it("priority cannot promote a tier lacking the capability or clear a ToS denial", async () => {
    const weak = cfg("weak", "w/good", "w/fast", {
      tiers: {
        good: { model: "w/good", capabilities: ["tools",], },
        fast: { model: "w/fast", capabilities: ["tools",], },
      },
    },);

    const denied = cfg("denied", "d/good", "d/fast", {
      harness: "codex",
      tosGrayzoneAcknowledged: undefined,
    },);

    const { selector, } = makeSelector([weak, denied,], {
      weak: { models: ["w/good", "w/fast",], },
      denied: { models: ["d/good", "d/fast",], },
    },);

    expect(
      await selector.select({
        taskType: "mechanical",
        needsCapabilities: ["thinking",],
        priority: 9,
      },),
    ).toEqual([],);
  });

  it("honors an explicit configured model on either tier", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);

    expect(
      await selector.select({
        taskType: "mechanical",
        needsCapabilities: [],
        priority: 3,
        model: "zai/flash",
      },),
    ).toEqual([{ profile: "p", tier: "fast", model: "zai/flash", },],);

    expect(
      await selector.select({
        taskType: "mechanical",
        needsCapabilities: [],
        model: "zai/glm",
      },),
    ).toEqual([{ profile: "p", tier: "good", model: "zai/glm", },],);
  });

  it("fails closed with model_not_advertised for a model the live adapter did not advertise", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, factory, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);
    const requirement = { taskType: "mechanical", needsCapabilities: [], model: "opencode/model", };

    expect(await selector.select(requirement,),).toEqual([],);
    await expect(selector.runTurn(requirement, "hi", factory,),).rejects.toThrow(HARNESS_MODEL_NOT_ADVERTISED,);
  });

  it("fails closed with model_not_advertised when enumeration fails on the open adapter", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const base = fakeFactory({ p: { models: ["zai/glm", "zai/flash",], }, },);
    let enumerations = 0;
    const factory: HarnessAdapterFactory = async (name, command, options,) => {
      const adapter = await base.factory(name, command, options,);
      const enumerate = adapter.enumerateModels.bind(adapter,);
      adapter.enumerateModels = () => {
        enumerations += 1;
        return enumerations === 1 ? enumerate() : Promise.reject(new Error("enumeration boom",),);
      };

      return adapter;
    };

    const registry = new ProfileRegistry({ acp: { enabled: true, profiles: [p,], }, factory, },);
    const selector = new ProfileSelector(
      {
        registry,
        ledger: new UsageLedger(() => 1),
        breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), () => 1,),
      },
      {},
    );

    const requirement = { taskType: "mechanical", needsCapabilities: [], model: "zai/flash", };

    expect(await selector.select(requirement,),).toEqual([],);
    await expect(selector.runTurn(requirement, "hi", factory,),).rejects.toThrow(HARNESS_MODEL_NOT_ADVERTISED,);
    expect(enumerations,).toBeGreaterThanOrEqual(2,);
  });

  it("denies an explicit model on openclaw even when it is configured and advertised", async () => {
    const p = cfg("p", "zai/glm", "zai/flash", { harness: "openclaw", },);
    const { selector, factory, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);
    const requirement = { taskType: "mechanical", needsCapabilities: [], model: "zai/flash", };

    expect(await selector.select(requirement,),).toEqual([],);
    await expect(selector.runTurn(requirement, "hi", factory,),).rejects.toThrow(HARNESS_MODEL_NOT_ADVERTISED,);
  });

  it("keeps model_not_allowed for an advertised id no tier configures", async () => {
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, factory, } = makeSelector(
      [p,],
      { p: { models: ["zai/glm", "zai/flash", "zai/ghost",], }, },
    );

    const requirement = { taskType: "mechanical", needsCapabilities: [], model: "zai/ghost", };

    expect(await selector.select(requirement,),).toEqual([],);
    await expect(selector.runTurn(requirement, "hi", factory,),).rejects.toThrow(HARNESS_MODEL_NOT_ALLOWED,);
  });

  it("refuses an opencode free id pinned to a non-opencode flavor before setModel", async () => {
    const p = cfg("codex-p", "opencode/hy4-flash-free", "codex/gpt", { harness: "codex", },);
    const { selector, factory, } = makeSelector([p,], {
      "codex-p": { models: ["opencode/hy4-flash-free", "codex/gpt",], },
    },);

    const requirement = { taskType: "mechanical", needsCapabilities: [], model: "opencode/hy4-flash-free", };

    expect(await selector.select(requirement,),).toEqual([],);
    await expect(selector.runTurn(requirement, "hi", factory,),)
      .rejects.toThrow(/model_flavor_mismatch.*opencode Zen id.*codex/,);
  });

  it("keeps an opencode pin the opencode session advertised", async () => {
    const p = cfg("zen", "opencode/good", "opencode/hy4-flash-free", { harness: "opencode", },);
    const { selector, factory, } = makeSelector([p,], {
      zen: { models: ["opencode/good", "opencode/hy4-flash-free",], },
    },);

    const requirement = { taskType: "mechanical", needsCapabilities: [], model: "opencode/hy4-flash-free", };

    expect(await selector.select(requirement,),).toEqual([
      { profile: "zen", tier: "fast", model: "opencode/hy4-flash-free", },
    ],);

    const turn = await selector.runTurn(requirement, "hi", factory,);
    expect(turn.profile,).toBe("zen",);
  });

  it("maps an ACP auth_required turn to a typed profile/flavor error", async () => {
    const p = cfg("zen", "opencode/good", "opencode/hy4-flash-free", { harness: "opencode", },);
    const { selector, factory, } = makeSelector([p,], {
      zen: { models: ["opencode/good", "opencode/hy4-flash-free",], failPrompt: "auth_required", },
    },);

    const refusal = await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,)
      .catch((error: unknown,) => error);

    expect(refusal,).toBeInstanceOf(HarnessAuthRequiredError,);
    if (!(refusal instanceof HarnessAuthRequiredError)) { throw new Error("expected auth_required",); }
    expect(refusal.profile,).toBe("zen",);
    expect(refusal.flavor,).toBe("opencode",);
    expect(refusal.reason,).toBe(ACP_AUTH_REQUIRED_REASON,);
    expect(refusal.message,).not.toContain("prompt auth_required boom",);
  });

  it("model override cannot clear a ToS denial or a missing capability", async () => {
    const denied = cfg("denied", "d/good", "d/fast", {
      harness: "codex",
      tosGrayzoneAcknowledged: undefined,
    },);

    const { selector, } = makeSelector([denied,], { denied: { models: ["d/good", "d/fast",], }, },);

    expect(
      await selector.select({
        taskType: "mechanical",
        needsCapabilities: [],
        model: "d/fast",
      },),
    ).toEqual([],);

    const ok = cfg("ok", "o/good", "o/fast",);
    const second = makeSelector([ok,], { ok: { models: ["o/good", "o/fast",], }, },).selector;
    expect(
      await second.select({
        taskType: "mechanical",
        needsCapabilities: ["thinking",],
        model: "o/fast",
        priority: 9,
      },),
    ).toEqual([],);
  });
});

describe("ProfileSelector prognosis free facts", () => {
  it("wires a live zero-cost id through walk so an urgent turn drops it", async () => {
    const provider = "flavor-pin-free-walk";
    withCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const p = cfg("p", `${provider}/good`, model, { harness: "opencode", },);
      const { selector, } = makeSelector([p,], { p: { models: [model,], }, },);
      const picks = await selector.select({
        taskType: "mechanical",
        needsCapabilities: [],
        prognosis: { urgency: "urgent", complexity: "mechanical", },
      },);

      expect(picks,).toEqual([],);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("reports free:true for a live-advertised zero-cost id", () => {
    const provider = "flavor-pin-free-true";
    withCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const selector = makeSelector(
        [cfg("p", `${provider}/good`, model, { harness: "opencode", },),],
        { p: { models: [model,], }, },
      ).selector;

      expect(factFor(selector, model, [model,],).free,).toBe(true,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("reports free:false for a live-advertised nonzero-cost id", () => {
    const provider = "flavor-pin-paid-false";
    withCost(provider, 2,);
    try {
      const model = `${provider}/model`;
      const selector = makeSelector(
        [cfg("p", `${provider}/good`, model, { harness: "opencode", },),],
        { p: { models: [model,], }, },
      ).selector;

      expect(factFor(selector, model, [model,],).free,).toBe(false,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("keeps free:null when the id is absent from the live listing", () => {
    const provider = "flavor-pin-unadvertised";
    withCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const selector = makeSelector(
        [cfg("p", `${provider}/good`, model, { harness: "opencode", },),],
        { p: { models: [model,], }, },
      ).selector;

      expect(factFor(selector, model, [],).free,).toBe(null,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("keeps free:null when the harness observation is stale", () => {
    const provider = "flavor-pin-stale";
    withCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      let now = 1_000_000;
      const clock = (): number => {
        const value = now;
        now += FREE_TIER_TTL_MS + 1;
        return value;
      };

      const selector = makeSelector(
        [cfg("p", `${provider}/good`, model, { harness: "opencode", },),],
        { p: { models: [model,], }, },
        { clock, },
      ).selector;

      expect(factFor(selector, model, [model,],).free,).toBe(null,);
    } finally {
      unregisterProvider(provider,);
    }
  });
});

describe("ProfileSelector free-tier ToS gate", () => {
  it("denies a live zero-cost id until its flavor/model/version ack exists", async () => {
    const provider = "free-tos-deny";
    withCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const p = cfg("p", `${provider}/good`, model, { harness: "opencode", },);
      const { selector, factory, } = makeSelector([p,], { p: { models: [model,], }, },);
      const requirement: TurnRequirement = { taskType: "mechanical", needsCapabilities: [], };

      expect(await selector.select(requirement,),).toEqual([],);
      await expect(selector.runTurn(requirement, "hi", factory,),).rejects.toThrow(
        HARNESS_FREE_TIER_UNACKNOWLEDGED,
      );
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("admits a live zero-cost id when its matching ack is stored", async () => {
    const provider = "free-tos-admit";
    withCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const key = freeTierAckKey({ flavor: "opencode", model, version: FREE_TIER_TOS_VERSION, },);
      harnessAdminSettings.update({ freeTierAcks: { [key]: true, }, },);
      const p = cfg("p", `${provider}/good`, model, { harness: "opencode", },);
      const { selector, } = makeSelector([p,], { p: { models: [model,], }, },);

      const picks = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
      expect(picks.map((c,) => ({ profile: c.profile, tier: c.tier, model: c.model, })),).toEqual([
        { profile: "p", tier: "fast", model, },
      ],);
    } finally {
      unregisterProvider(provider,);
    }
  });
});
describe("ProfileSelector.runTurn", () => {
  it("rotates to the next candidate on failure and records breaker failures", async () => {
    const a = cfg("a", "a/good", "a/bad",);
    const b = cfg("b", "b/good", "b/works",);
    const specs = {
      a: { models: ["a/good", "a/bad",], failPrompt: "prompt" as const, },
      b: { models: ["b/good", "b/works",], },
    };

    const { selector, factory, } = makeSelector([a, b,], specs,);
    const turn = await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,);
    expect(turn.profile,).toBe("b",);
    expect(turn.model,).toBe("b/works",);
    expect(turn.result.text,).toBe("ok",);
    expect(turn.result.usage?.totalTokens,).toBe(15,);
  });

  it("does not rotate after a failure carrying proven side effects", async () => {
    const a = cfg("a", "a/good", "a/fast",);
    const b = cfg("b", "b/good", "b/works",);
    const { selector, factory, logs, } = makeSelector([a, b,], {
      a: {
        models: ["a/good", "a/fast",],
        sideEffectError: new HarnessAcpError("prompt", "tool already ran", {
          sideEffects: { toolCalls: 1, toolResults: 1, },
        },),
      },
      b: { models: ["b/good", "b/works",], },
    },);

    await expect(
      selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,),
    ).rejects.toThrow("tool already ran",);

    expect(logs.get("b",)?.prompts ?? [],).toHaveLength(0,);
  });

  it("throws a typed error when no candidates remain", async () => {
    const { selector, } = makeSelector([], {},);
    await expect(
      selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", fakeFactory({},).factory,),
    ).rejects.toThrow(/no harness profile satisfies/,);
  });

  it("names tos_unacknowledged when ToS denial emptied the candidate list", async () => {
    const a = cfg("a", "a/good", "a/fast", { harness: "codex", tosGrayzoneAcknowledged: false, },);
    const b = cfg("b", "b/good", "b/fast", {
      harness: "claude-code",
      tosGrayzoneAcknowledged: undefined,
    },);

    const { selector, factory, } = makeSelector([a, b,], {
      a: { models: ["a/good", "a/fast",], },
      b: { models: ["b/good", "b/fast",], },
    },);

    await expect(
      selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,),
    ).rejects.toThrow(
      new RegExp(`${HARNESS_TOS_UNACKNOWLEDGED}:a.*${HARNESS_TOS_UNACKNOWLEDGED}:b`, "s",),
    );
  });

  it("feeds usage into the ledger from the recorded run", async () => {
    const p = cfg("p", "zai/glm", "zai/flash", { limits: { tokensPerDay: 15, }, },);
    const { selector, factory, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);
    await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,);
    const after = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(after,).toEqual([],);
  });
});

// Resource contract: in-memory fakes + the in-memory admin-settings store —
// seeded per case, reset in beforeEach AND afterEach so a failed test can
// never leak store state into siblings (other suites in this file rely on
// the unseeded file-config fallback). No DB, no ports, no fixed paths.
describe("ProfileSelector effective admin settings (BUG 369e695)", () => {
  beforeEach(() => {
    resetHarnessAdminSettings();
  },);

  afterEach(() => {
    resetHarnessAdminSettings();
  },);

  it("a UI-toggled ack enables a subscription-backed profile without a config-file edit", async () => {
    const p = cfg("p", "p/good", "p/fast", { harness: "codex", tosGrayzoneAcknowledged: false, },);
    initHarnessAdminSettings({ enabled: true, profiles: [p,], },);
    const { selector, } = makeSelector([p,], { p: { models: ["p/good", "p/fast",], }, },);

    // Before the toggle: gated.
    const before = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(before,).toEqual([],);

    // The admin save path lands here as an override ack — no config edit.
    harnessAdminSettings.update({ acks: { p: true, }, },);
    const after = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(after,).toEqual([{ profile: "p", tier: "fast", model: "p/fast", },],);
  });

  it("a disabled override suppresses selection even with file enabled: true", async () => {
    const p = cfg("p", "p/good", "p/fast",);
    initHarnessAdminSettings({ enabled: true, profiles: [p,], },);
    harnessAdminSettings.update({ enabled: false, },);
    const { selector, factory, } = makeSelector([p,], { p: { models: ["p/good", "p/fast",], }, },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toEqual([],);
    await expect(
      selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,),
    ).rejects.toThrow(/no harness profile satisfies/,);
  });

  it("an enabled override over a file-disabled config enables selection", async () => {
    const p = cfg("p", "p/good", "p/fast",);
    initHarnessAdminSettings({ enabled: false, profiles: [p,], },);
    harnessAdminSettings.update({ enabled: true, },);
    const { selector, } = makeSelector([p,], { p: { models: ["p/good", "p/fast",], }, },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toHaveLength(1,);
  });

  it("no-downgrade: an unseeded store falls back to file-config behavior", async () => {
    // Store deliberately unseeded (reset in beforeEach): the file flag
    // governs, exactly as before the effective view existed.
    const p = cfg("p", "p/good", "p/fast",);
    const { selector, } = makeSelector([p,], { p: { models: ["p/good", "p/fast",], }, },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toHaveLength(1,);
  });

  it("an override ack cannot be revoked below the file flag (OR semantics)", async () => {
    const p = cfg("p", "p/good", "p/fast", { harness: "codex", tosGrayzoneAcknowledged: true, },);
    initHarnessAdminSettings({ enabled: true, profiles: [p,], },);
    harnessAdminSettings.update({ acks: {}, },);
    const { selector, } = makeSelector([p,], { p: { models: ["p/good", "p/fast",], }, },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toHaveLength(1,);
  });
});

describe("isConfiguredHarnessModel", () => {
  it("HARNESS_MODEL_NOT_ALLOWED is the explicit-model skip code", () => {
    expect(HARNESS_MODEL_NOT_ALLOWED,).toBe("model_not_allowed",);
  });

  it("matches a tier model on the named profile", () => {
    const p = cfg("p", "p/good", "p/fast",);
    initHarnessAdminSettings({ enabled: true, profiles: [p,], },);
    expect(isConfiguredHarnessModel("p/good", "p",),).toBe(true,);
    expect(isConfiguredHarnessModel("other/model", "p",),).toBe(false,);
  });

  it("matches across profiles when no profile scope is given", () => {
    const p = cfg("p", "p/good", "p/fast",);
    initHarnessAdminSettings({ enabled: true, profiles: [p,], },);
    expect(isConfiguredHarnessModel("p/fast",),).toBe(true,);
    expect(isConfiguredHarnessModel("nope/nope",),).toBe(false,);
  });

  it("is false on the unseeded store", () => {
    expect(isConfiguredHarnessModel("p/good", "p",),).toBe(false,);
  });
});

describe("ProfileSelector skip-reason counters", () => {
  it("increments fixed skip reasons at admission points", async () => {
    let t = 10_000;
    const clock = (): number => t;
    const gated = cfg("gated", "d/good", "d/fast", {
      harness: "codex",
      tosGrayzoneAcknowledged: undefined,
    },);

    const limited = cfg("limited", "l/good", "l/flash", { limits: { rpm: 1, }, },);
    const broken = cfg("broken", "b/good", "b/fast", { health: { maxConsecutiveFailures: 1, cooldownMs: 5_000, }, },);

    const { selector, factory, } = makeSelector(
      [gated, limited, broken,],
      {
        gated: { models: ["d/good", "d/fast",], },
        limited: { models: ["l/good", "l/flash",], },
        broken: { models: ["b/good", "b/fast",], failPrompt: "prompt", },
      },
      { clock, },
    );

    // Exhaust limited profile.
    await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], profile: "limited", }, "hi", factory,);
    // Trip breaker on broken profile.
    await expect(
      selector.runTurn(
        { taskType: "mechanical", needsCapabilities: [], profile: "broken", },
        "hi",
        fakeFactory({},).factory,
      ),
    ).rejects.toThrow();

    // Selection pass: gated=tos, limited=quota, broken=breaker.
    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(picks,).toEqual([],);

    // health: profile probe is not healthy.
    const sick = cfg("sick", "s/good", "s/fast",);
    const { selector: selectorHealth, } = makeSelector([sick,], { sick: { models: [], failProbe: true, }, },);
    const healthPicks = await selectorHealth.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);
    expect(healthPicks,).toEqual([],);

    // Explicit model mismatch and capability mismatch on a healthy profile.
    const ok = cfg("ok", "o/good", "o/fast",);
    const { selector: selector2, } = makeSelector([ok,], { ok: { models: ["o/good", "o/fast",], }, },);
    const mismatch = await selector2.select({
      taskType: "mechanical",
      needsCapabilities: ["tools",],
      model: "o/other",
    },);

    expect(mismatch,).toEqual([],);
    const cap = await selector2.select({
      taskType: "mechanical",
      needsCapabilities: ["thinking",],
    },);

    expect(cap,).toEqual([],);

    const counts = getHarnessSkipReasonCounts();
    expect(counts.tos_unacknowledged,).toBeGreaterThanOrEqual(1,);
    expect(counts.quota,).toBeGreaterThanOrEqual(1,);
    expect(counts.breaker,).toBeGreaterThanOrEqual(1,);
    expect(counts.health,).toBeGreaterThanOrEqual(1,);
    expect(counts.model_not_allowed,).toBeGreaterThanOrEqual(1,);
    expect(counts.capability,).toBeGreaterThanOrEqual(1,);
  });
});

describe("ProfileSelector routing decision observability", () => {
  it("records metadata-only decision when enabled", async () => {
    process.env[ROUTING_DECISION_OBSERVABILITY_ENV] = "1";
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, factory, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);

    const turn = await selector.runTurn({ taskType: "mechanical", needsCapabilities: ["tools",], }, "hi", factory,);
    expect(turn.profile,).toBe("p",);

    const records = getRoutingDecisions();
    expect(records.length,).toBeGreaterThanOrEqual(1,);
    const selected = records.find((r,) => r.outcome === "selected" && r.policySource === "run-turn");
    expect(selected?.source,).toBe("harness-profile-selector",);
    expect(selected?.taskType,).toBe("mechanical",);
    expect(selected?.winner,).toBe("p",);
    expect(selected?.candidates[0]?.id,).toBe("p",);
    expect(selected?.candidates[0]?.model,).toBe("zai/flash",);
    // metadata only
    expect(JSON.stringify(records,),).not.toContain('"hi"',);
  });

  it("does not record when disabled by default", async () => {
    delete process.env[ROUTING_DECISION_OBSERVABILITY_ENV];
    const p = cfg("p", "zai/glm", "zai/flash",);
    const { selector, factory, } = makeSelector([p,], { p: { models: ["zai/glm", "zai/flash",], }, },);
    await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,);
    expect(getRoutingDecisions(),).toEqual([],);
  });
});

describe("ProfileSelector advisory characteristic tie-break", () => {
  const NOW = Date.parse("2026-12-05T12:05:00.000Z",);

  function graded(
    profile: string,
    model: string,
    verdict = "good",
  ): GradingCharacteristicRow {
    return {
      provider: "",
      model,
      profile,
      tier: "",
      task_type: "",
      surface: "",
      context_band: "",
      verdict,
      confidence: 1,
      sample_count: 20,
      use_scenario_tags_json: "[]",
      pitfall_tags_json: "[]",
      evidence_refs_json: "[]",
      quality_score: 1,
      error_rate: 0,
      latency_p50_ms: null,
      latency_p95_ms: null,
      cost_per_1k_observed: null,
      window_start: "2026-12-05T11:00:00.000Z",
      window_end: "2026-12-05T12:00:00.000Z",
      last_graded_at: "2026-12-05T12:00:00.000Z",
      rubric_version: "v1",
      source: "shadow",
    };
  }

  function pair() {
    return [
      cfg("a", "a/good", "a/fast",),
      cfg("b", "b/good", "b/fast",),
    ];
  }

  function specs() {
    return {
      a: { models: ["a/good", "a/fast",], },
      b: { models: ["b/good", "b/fast",], },
    };
  }

  const requirement: TurnRequirement = { taskType: "mechanical", needsCapabilities: ["tools",], };

  it("leaves the order untouched unless the config opts in", async () => {
    const { selector, } = makeSelector(pair(), specs(), {
      characteristics: [graded("b", "b/fast",),],
      characteristicNow: NOW,
    },);

    const picks = await selector.select(requirement,);
    expect(picks.map((c,) => c.profile),).toEqual(["a", "b",],);
  });

  it("applies a stable advisory order when opted in", async () => {
    const { selector, } = makeSelector(pair(), specs(), {
      characteristics: [graded("b", "b/fast",),],
      characteristicTieBreak: true,
      characteristicNow: NOW,
    },);

    const first = await selector.select(requirement,);
    expect(first.map((c,) => c.profile),).toEqual(["b", "a",],);
    const second = await selector.select(requirement,);
    expect(second.map((c,) => c.profile),).toEqual(["b", "a",],);
  });

  it("keeps typed tier precedence above the advisory signal", async () => {
    const { selector, } = makeSelector(pair(), specs(), {
      characteristics: [graded("a", "a/fast",), graded("b", "b/good", "poor",),],
      characteristicTieBreak: true,
      characteristicNow: NOW,
    },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], priority: 1, },);
    expect(picks.map((c,) => `${c.profile}/${c.tier}`),).toEqual(["a/good", "b/good", "a/fast", "b/fast",],);
  });

  it("keeps the ToS denial intact with the flag on", async () => {
    const denied = cfg("denied", "d/good", "d/fast", {
      harness: "codex",
      tosGrayzoneAcknowledged: undefined,
    },);

    const ok = cfg("ok", "o/good", "o/fast",);
    const { selector, } = makeSelector([denied, ok,], {
      denied: { models: ["d/good", "d/fast",], },
      ok: { models: ["o/good", "o/fast",], },
    }, {
      characteristics: [graded("denied", "d/fast",),],
      characteristicTieBreak: true,
      characteristicNow: NOW,
    },);

    const picks = await selector.select(requirement,);
    expect(picks.map((c,) => c.profile),).toEqual(["ok",],);
  });
});

describe("ProfileSelector limit-hit skips", () => {
  /** Assert one denial surfaces its skip code and emits the mapped metadata. */
  async function expectDenied(
    code: "quota_exhausted" | "rpm_exceeded" | "token_cap_exceeded",
    opts: {
      extra?: Partial<AcpProfileConfig>;
      specs?: Parameters<typeof fakeFactory>[0];
      ledger?: UsageLedger;
    },
  ): Promise<void> {
    setLimitHitEventsEnabled(true,);
    const next = captureLimitHit();
    const { selector, factory, } = makeSelector(
      [cfg("p", "zai/glm", "zai/flash", opts.extra ?? {},),],
      opts.specs ?? { p: { models: ["zai/glm", "zai/flash",], }, },
      { clock: (): number => 10_000, ledger: opts.ledger, },
    );

    const requirement: TurnRequirement = {
      taskType: "mechanical",
      needsCapabilities: [],
      turnId: "turn-limit",
    };

    await expect(selector.runTurn(requirement, "secret prompt text", factory,),).rejects.toThrow(`${code}:p`,);
    await next;

    const hits = logEntries.filter((entry,) => entry.message === "harness limit hit");
    expect(hits,).toHaveLength(1,);
    expect(hits[0]?.meta,).toMatchObject({
      reason: code,
      provider: "p",
      model: "zai/flash",
      task: "mechanical",
      turnId: "turn-limit",
    },);

    expect(typeof hits[0]?.meta?.resetAtMs,).toBe("number",);
    expect(JSON.stringify(hits,),).not.toContain("secret prompt text",);
  }

  it("an exhausted quota report surfaces quota_exhausted and emits", async () => {
    await expectDenied("quota_exhausted", {
      specs: {
        p: {
          models: ["zai/glm", "zai/flash",],
          quotaSurface: "omp-ext",
          usageReports: [{
            providerId: "zai",
            status: "exhausted",
            remainingFraction: 0,
            resetsAt: "2099-01-01T00:00:00.000Z",
          },],
        },
      },
    },);
  });

  it("an rpm denial surfaces rpm_exceeded and emits", async () => {
    const ledger = new UsageLedger((): number => 10_000);
    ledger.record("p", 0,);
    await expectDenied("rpm_exceeded", { extra: { limits: { rpm: 1, }, }, ledger, },);
  });

  it("a token-cap denial surfaces token_cap_exceeded and emits", async () => {
    const ledger = new UsageLedger((): number => 10_000);
    ledger.record("p", 10,);
    await expectDenied("token_cap_exceeded", { extra: { limits: { tokensPerDay: 5, }, }, ledger, },);
  });
});

/** Register one provider price; unique names keep each case isolated. */
function withFreeCost(provider: string, cost: number,): void {
  registerProvider(provider, {
    capabilities: { label: provider, costPer1kTokens: cost, },
  } as unknown as LLMProvider,);
}

// hint: Structural and logic conflict. Both design and behavior differ.
/** Narrow the selector to its fact builder for free-truth assertions. */
async function factFor(
  selector: ProfileSelector,
  model: string,
  advertised: readonly string[] | null,
): Promise<PrognosisCandidate> {
  const probe = selector as unknown as {
    prognosisFacts(options: {
      candidate: TurnCandidate;
      discovered: Map<string, number>;
      advertised: readonly string[] | null;
    },): Promise<PrognosisCandidate>;
  };

  return probe.prognosisFacts({
    candidate: { profile: "p", tier: "fast", model, },
    discovered: new Map(),
    advertised,
  },);
}

describe("ProfileSelector free-tier facts and ToS gate", () => {
  it("reports free:true for a live-advertised zero-cost id", async () => {
    const provider = "admission-free-true";
    withFreeCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const selector = makeSelector(
        [cfg("p", `${provider}/good`, model, { harness: "opencode", },),],
        { p: { models: [model,], }, },
      ).selector;

      expect((await factFor(selector, model, [model,],)).free,).toBe(true,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("reports free:false for a live-advertised nonzero-cost id", async () => {
    const provider = "admission-paid-false";
    withFreeCost(provider, 2,);
    try {
      const model = `${provider}/model`;
      const selector = makeSelector(
        [cfg("p", `${provider}/good`, model, { harness: "opencode", },),],
        { p: { models: [model,], }, },
      ).selector;

      expect((await factFor(selector, model, [model,],)).free,).toBe(false,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("keeps free:null when the id is absent from the live listing", async () => {
    const provider = "admission-unadvertised";
    withFreeCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const selector = makeSelector(
        [cfg("p", `${provider}/good`, model, { harness: "opencode", },),],
        { p: { models: [model,], }, },
      ).selector;

      expect((await factFor(selector, model, [],)).free,).toBe(null,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("reads observation and now atomically: an advancing clock cannot stale a fresh fact", async () => {
    const provider = "admission-stale";
    withFreeCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      let now = 1_000_000;
      const clock = (): number => {
        const value = now;
        now += FREE_TIER_TTL_MS + 1;
        return value;
      };

      const selector = makeSelector(
        [cfg("p", `${provider}/good`, model, { harness: "opencode", },),],
        { p: { models: [model,], }, },
        { clock, },
      ).selector;

      // Same-call observation and now share one clock read: always fresh.
      expect((await factFor(selector, model, [model,],)).free,).toBe(true,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("denies a live zero-cost id until its flavor/model/version ack exists", async () => {
    const provider = "free-tos-deny";
    withFreeCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const p = cfg("p", `${provider}/good`, model, { harness: "opencode", },);
      const { selector, factory, } = makeSelector([p,], { p: { models: [model,], }, },);
      const requirement: TurnRequirement = { taskType: "mechanical", needsCapabilities: [], };

      expect(await selector.select(requirement,),).toEqual([],);
      await expect(selector.runTurn(requirement, "hi", factory,),).rejects.toThrow(
        HARNESS_FREE_TIER_UNACKNOWLEDGED,
      );
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("admits a live zero-cost id with a matching ack and drops it on an urgent turn", async () => {
    const provider = "free-tos-admit";
    withFreeCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const key = freeTierAckKey({ flavor: "opencode", model, version: FREE_TIER_TOS_VERSION, },);
      harnessAdminSettings.update({ freeTierAcks: { [key]: true, }, },);
      const p = cfg("p", `${provider}/good`, model, { harness: "opencode", },);
      const { selector, } = makeSelector([p,], { p: { models: [model,], }, },);
      const requirement: TurnRequirement = {
        taskType: "mechanical",
        needsCapabilities: [],
        prognosis: { urgency: "urgent", complexity: "mechanical", },
      };

      expect(await selector.select(requirement,),).toEqual([],);
      expect(await selector.select({ taskType: "mechanical", needsCapabilities: [], },),).toEqual([
        expect.objectContaining({ profile: "p", tier: "fast", model, },),
      ],);
    } finally {
      unregisterProvider(provider,);
    }
  });
});

/** Await the next limit-hit warn line. */
function captureLimitHit(): Promise<LogEntry> {
  logEntries.length = 0;
  nextLimitHit = Promise.withResolvers<LogEntry>();
  return nextLimitHit.promise;
}
