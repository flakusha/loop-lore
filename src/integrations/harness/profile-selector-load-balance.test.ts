// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ProfileSelector load-balance wiring: soft quality/headroom ordering after
 * the hard gates. In-memory fakes only — no DB, ports, subprocess or shared
 * fixtures; every case owns its selector, ledger and breaker.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import { resetHarnessAdminSettings, } from "./admin-settings";
import { type FakeAdapterSpec, fakeFactory, } from "./fakes";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { ProfileSelector, } from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

// The admin-settings singleton is process-shared; other files seed it.
beforeEach(() => {
  resetHarnessAdminSettings();
},);

afterEach(() => {
  resetHarnessAdminSettings();
},);

/** One profile with both tiers; caps/health can be overridden per case. */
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

/** Fake specs advertising every configured model of the given profiles. */
function specsOf(profiles: AcpProfileConfig[],): Record<string, FakeAdapterSpec> {
  return Object.fromEntries(profiles.map((profile,) => [
    profile.name,
    { models: Object.values(profile.tiers,).map((tier,) => tier.model), },
  ]),);
}

/** Build a selector with its collaborators exposed for usage/breaker setup. */
function makeSelector(
  profiles: AcpProfileConfig[],
  specs: Record<string, FakeAdapterSpec>,
  opts: {
    clock?: () => number;
    costs?: Map<string, number>;
    quality?: Map<string, number>;
  } = {},
): { selector: ProfileSelector; ledger: UsageLedger; breaker: ProfileBreaker } {
  const { factory, } = fakeFactory(specs,);
  const registry = new ProfileRegistry({ acp: { enabled: true, profiles, }, factory, },);
  const ledger = new UsageLedger(opts.clock ?? ((): number => 1),);
  const breaker = new ProfileBreaker(registry.healthThresholds.bind(registry,), opts.clock ?? ((): number => 1),);
  const selector = new ProfileSelector(
    { registry, ledger, breaker, },
    { costPer1kTokens: opts.costs, qualityByModel: opts.quality, clock: opts.clock, },
  );

  return { selector, ledger, breaker, };
}

describe("ProfileSelector load-balance wiring", () => {
  it("high priority prefers the higher-rated candidate when cost ties", async () => {
    const a = cfg("lb-a", "lb-a/good", "lb-a/fast",);
    const b = cfg("lb-b", "lb-b/rated", "lb-b/fast",);
    const { selector, } = makeSelector([a, b,], specsOf([a, b,],), {
      costs: new Map([["lb-a/good", 1,], ["lb-b/rated", 1,],],),
      quality: new Map([["rated", 0.9,],],),
    },);

    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: [],
      priority: 2,
    },);

    expect(picks.slice(0, 2,).map((candidate,) => candidate.profile),).toEqual(["lb-b", "lb-a",],);
    expect(picks.slice(0, 2,).map((candidate,) => candidate.tier),).toEqual(["good", "good",],);
  });

  it("low priority prefers the candidate with more token headroom", async () => {
    const a = cfg("lb-a", "lb-a/good", "lb-a/fast", { limits: { tokensPerDay: 1000, }, },);
    const b = cfg("lb-b", "lb-b/good", "lb-b/fast", { limits: { tokensPerDay: 1000, }, },);
    const { selector, ledger, } = makeSelector([a, b,], specsOf([a, b,],), {
      costs: new Map([["lb-a/fast", 1,], ["lb-b/fast", 1,],],),
    },);

    ledger.record("lb-a", 900,);
    ledger.record("lb-b", 100,);

    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: [],
      priority: -1,
    },);

    expect(picks.map((candidate,) => candidate.profile),).toEqual(["lb-b", "lb-a",],);
  });

  it("an explicit model pin keeps input order despite headroom differences", async () => {
    const a = cfg("lb-a", "lb-a/good", "lb-shared/fast", { limits: { tokensPerDay: 1000, }, },);
    const b = cfg("lb-b", "lb-b/good", "lb-shared/fast", { limits: { tokensPerDay: 1000, }, },);
    const { selector, ledger, } = makeSelector([a, b,], specsOf([a, b,],), {
      costs: new Map([["lb-shared/fast", 1,],],),
    },);

    ledger.record("lb-a", 900,);
    ledger.record("lb-b", 100,);

    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: [],
      priority: -1,
      model: "lb-shared/fast",
    },);

    expect(picks.map((candidate,) => candidate.profile),).toEqual(["lb-a", "lb-b",],);
  });

  it("unscored models with no ledger facts keep the cost order", async () => {
    const a = cfg("lb-a", "lb-a/good", "lb-a/cheap",);
    const b = cfg("lb-b", "lb-b/good", "lb-b/pricey",);
    const { selector, } = makeSelector([a, b,], specsOf([a, b,],), {
      costs: new Map([["lb-a/cheap", 0.1,], ["lb-b/pricey", 9,],],),
    },);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(picks.map((candidate,) => candidate.profile),).toEqual(["lb-a", "lb-b",],);
  });

  it("a zero tokensPerDay limit keeps neutral headroom and the cost order", async () => {
    const zero = cfg("lb-zero", "lb-zero/good", "lb-zero/cheap", { limits: { tokensPerDay: 0, }, },);
    const pricey = cfg("lb-pricey", "lb-pricey/good", "lb-pricey/pricey",);
    const profiles = [zero, pricey,];
    const { selector, ledger, } = makeSelector(profiles, specsOf(profiles,), {
      costs: new Map([["lb-zero/cheap", 0.1,], ["lb-pricey/pricey", 9,],],),
    },);

    // A real ledger denies a zero cap, so stub only the gate to isolate the
    // comparator input; the recorded zero usage still reaches headroom.
    ledger.record("lb-zero", 0,);
    ledger.check = () => ({ allowed: true, });

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: [], },);
    expect(picks.map((candidate,) => candidate.profile),).toEqual(["lb-zero", "lb-pricey",],);
  });

  it("does not bypass ToS, capability, ledger or breaker gates for a well-rated candidate", async () => {
    const denied = cfg("lb-denied", "lb-denied/good", "lb-denied/fast", {
      harness: "codex",
      tosGrayzoneAcknowledged: undefined,
    },);

    const weak = cfg("lb-weak", "lb-weak/good", "lb-weak/fast", {
      tiers: {
        good: { model: "lb-weak/good", capabilities: ["tools",], },
        fast: { model: "lb-weak/fast", capabilities: ["tools",], },
      },
    },);

    const exhausted = cfg("lb-exhausted", "lb-exhausted/good", "lb-exhausted/fast", {
      limits: { tokensPerDay: 10, },
    },);

    const tripped = cfg("lb-tripped", "lb-tripped/good", "lb-tripped/fast", {
      health: { maxConsecutiveFailures: 1, cooldownMs: 60_000, },
    },);

    const ok = cfg("lb-ok", "lb-ok/good", "lb-ok/fast", {
      tiers: {
        good: { model: "lb-ok/good", capabilities: ["tools",], },
        fast: { model: "lb-ok/fast", capabilities: ["tools", "thinking",], },
      },
    },);

    const profiles = [denied, weak, exhausted, tripped, ok,];
    const { selector, ledger, breaker, } = makeSelector(profiles, specsOf(profiles,), {
      costs: new Map([
        ["lb-denied/good", 0.01,],
        ["lb-weak/good", 0.01,],
        ["lb-exhausted/good", 0.01,],
        ["lb-tripped/good", 0.01,],
        ["lb-ok/fast", 9,],
      ],),
      quality: new Map([
        ["lb-denied/good", 1,],
        ["lb-weak/good", 1,],
        ["lb-exhausted/good", 1,],
        ["lb-tripped/good", 1,],
        ["lb-ok/fast", 0.1,],
      ],),
    },);

    ledger.record("lb-exhausted", 10,);
    breaker.onFailure("lb-tripped",);

    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: ["thinking",],
      priority: 2,
    },);

    expect(picks.map((candidate,) => ({
      profile: candidate.profile,
      tier: candidate.tier,
      model: candidate.model,
    })),).toEqual([{ profile: "lb-ok", tier: "fast", model: "lb-ok/fast", },],);
  });
});
