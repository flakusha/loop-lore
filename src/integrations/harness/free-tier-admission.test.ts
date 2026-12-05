// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Free-tier admission in the profile selector: a live-advertised zero-cost
 * model is denied until its exact version:flavor:model ack exists; a bare
 * price hint or an unadvertised id is not treated as free. In-memory fakes
 * and per-case provider names keep the cases isolated and parallel-safe.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { type AcpProfileConfig, } from "../../config/schema/harness";
import { registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import type { LLMProvider, } from "../../generation/providers/types";
import { harnessAdminSettings, resetHarnessAdminSettings, } from "./admin-settings";
import { fakeFactory, } from "./fakes";
import { FREE_TIER_TOS_VERSION, freeTierAckKey, } from "./free-tier-tos";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { HARNESS_FREE_TIER_UNACKNOWLEDGED, ProfileSelector, } from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

/** Register one unique provider price; the caller unregisters in finally. */
function withCost(provider: string, cost: number,): void {
  registerProvider(provider, {
    capabilities: { label: provider, costPer1kTokens: cost, },
  } as unknown as LLMProvider,);
}

/** Build a selector whose fake adapter advertises the given model ids. */
function makeSelector(profile: AcpProfileConfig, models: string[],): {
  selector: ProfileSelector;
  factory: ReturnType<typeof fakeFactory>["factory"];
} {
  const { factory, } = fakeFactory({ [profile.name]: { models, }, },);
  const registry = new ProfileRegistry({ acp: { enabled: true, profiles: [profile,], }, factory, },);
  const selector = new ProfileSelector(
    {
      registry,
      ledger: new UsageLedger(() => 1),
      breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), () => 1,),
    },
    {},
  );

  return { selector, factory, };
}

/** One opencode-flavored profile with a zero-cost and a paid tier. */
function profile(good: string, fast: string,): AcpProfileConfig {
  return {
    name: "p",
    command: ["fake", "p",],
    harness: "opencode",
    tiers: {
      good: { model: good, capabilities: [], },
      fast: { model: fast, capabilities: [], },
    },
    tosGrayzoneAcknowledged: true,
  };
}

beforeEach(() => {
  resetHarnessAdminSettings();
},);

afterEach(() => {
  resetHarnessAdminSettings();
},);

describe("ProfileSelector free-tier ToS admission", () => {
  it("denies a live zero-cost id until its exact ack exists", async () => {
    const provider = "free-tos-deny-1205";
    withCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const { selector, factory, } = makeSelector(profile(`${provider}/good`, model,), [model,],);
      const requirement = { taskType: "mechanical", needsCapabilities: [], };

      expect(await selector.select(requirement,),).toEqual([],);
      await expect(selector.runTurn(requirement, "hi", factory,),)
        .rejects.toThrow(HARNESS_FREE_TIER_UNACKNOWLEDGED,);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("admits the same id once version, flavor and model all match", async () => {
    const provider = "free-tos-admit-1205";
    withCost(provider, 0,);
    try {
      const model = `${provider}/model`;
      const key = freeTierAckKey({ flavor: "opencode", model, version: FREE_TIER_TOS_VERSION, },);
      harnessAdminSettings.update({ freeTierAcks: { [key]: true, }, },);
      const { selector, } = makeSelector(profile(`${provider}/good`, model,), [model,],);

      expect(await selector.select({ taskType: "mechanical", needsCapabilities: [], },),).toMatchObject([
        { profile: "p", tier: "fast", model, },
      ],);
    } finally {
      unregisterProvider(provider,);
    }
  });

  it("keeps an advertised model with no registered price out of the free gate", async () => {
    const provider = "free-tos-unpriced-1205";
    const model = `${provider}/model`;
    const { selector, } = makeSelector(profile(`${provider}/good`, model,), [model,],);

    expect(await selector.select({ taskType: "mechanical", needsCapabilities: [], },),).toMatchObject([
      { profile: "p", tier: "fast", model, },
    ],);
  });
});
