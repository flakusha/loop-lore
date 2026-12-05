// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Budget prognosis wiring: the selector hands its admitted candidates to the
 * routing-rule budget when (and only when) the caller declares a prognosis.
 *
 * Resource contract: in-memory fakes only — no DB, no ports, no subprocess,
 * no fixed paths, no shared fixtures. The admin-settings singleton is reset
 * before and after every case, so the file-config fallback governs whatever
 * order the cases run in.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import { resetHarnessAdminSettings, } from "./admin-settings";
import { type FakeAdapterSpec, fakeFactory, } from "./fakes";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { ProfileSelector, } from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

/** One profile with a good and a fast tier on distinct models. */
function cfg(name: string, good: string, fast: string,): AcpProfileConfig {
  return {
    name,
    command: ["fake", name,],
    tiers: {
      good: { model: good, capabilities: ["tools", "thinking",], },
      fast: { model: fast, capabilities: ["tools",], },
    },
    tosGrayzoneAcknowledged: true,
  };
}

/** A selector over the profiles, each harness advertising its models. */
function makeSelector(
  profiles: AcpProfileConfig[],
  specs: Record<string, FakeAdapterSpec>,
  costs?: Map<string, number>,
): ProfileSelector {
  const { factory, } = fakeFactory(specs,);
  const registry = new ProfileRegistry({ acp: { enabled: true, profiles, }, factory, },);
  return new ProfileSelector({
    registry,
    ledger: new UsageLedger(() => 1),
    breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), () => 1,),
  }, { costPer1kTokens: costs, },);
}

beforeEach(() => {
  resetHarnessAdminSettings();
},);

afterEach(() => {
  resetHarnessAdminSettings();
},);

describe("ProfileSelector budget prognosis", () => {
  it("keeps a declared judgment turn on the good tier only", async () => {
    const p = cfg("p", "p/good", "p/fast",);
    const selector = makeSelector([p,], { p: { models: ["p/good", "p/fast",], }, },);

    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: ["tools",],
      prognosis: { urgency: "normal", complexity: "judgment", },
    },);

    expect(picks,).toEqual([{ profile: "p", tier: "good", model: "p/good", },],);
  });

  it("admits no candidate when the declared prognosis does not fit", async () => {
    // hint: Logic changed on both sides. Requires understanding intent of each change.
    // Only the free fast model is advertised; a turn that does not tolerate
    // delay has no option left (rule 6).
    const p = cfg("p", "p/good", "p/free",);
    const selector = makeSelector([p,], { p: { models: ["p/free",], }, }, new Map([["p/free", 0,],],),);

    const picks = await selector.select({
      taskType: "mechanical",
      needsCapabilities: ["tools",],
      prognosis: { urgency: "urgent", complexity: "mechanical", },
    },);

    expect(picks,).toEqual([],);
  });

  it("leaves the admission order untouched without a declared prognosis", async () => {
    const p = cfg("p", "p/good", "p/free",);
    const selector = makeSelector([p,], { p: { models: ["p/good", "p/free",], }, }, new Map([["p/free", 0,],],),);

    const picks = await selector.select({ taskType: "mechanical", needsCapabilities: ["tools",], },);

    expect(picks,).toEqual([
      expect.objectContaining({
        profile: "p",
        tier: "fast",
        model: "p/free",
        cost: 0,
        headroom: undefined,
        quality: undefined,
      },),
    ],);
  });
});
