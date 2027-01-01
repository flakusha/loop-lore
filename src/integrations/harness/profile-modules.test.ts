// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit coverage for the admission + pricing splits
 * (`profile-admission.ts`, `profile-pricing.ts`). The selector suites cover
 * these paths end to end; these cases pin the extracted units.
 */
import { describe, expect, it, } from "bun:test";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import type { HarnessAdminSettingsView, } from "./admin-settings";
import { fakeFactory, } from "./fakes";
import { covers, pinnedTo, tosDenied, } from "./profile-admission";
import { costOf, discoveredCosts, } from "./profile-pricing";
import { ProfileRegistry, } from "./profile-registry";

/** Minimal profile config for registry-backed cases. */
function cfg(name: string, extra: Partial<AcpProfileConfig> = {},): AcpProfileConfig {
  return {
    name,
    command: ["fake", name,],
    tiers: {
      good: { model: `${name}/good`, capabilities: ["tools", "thinking",], },
      fast: { model: `${name}/fast`, capabilities: ["tools",], },
    },
    tosGrayzoneAcknowledged: true,
    ...extra,
  };
}

describe("covers", () => {
  it("admits when the tier covers every need", () => {
    expect(covers(["tools", "thinking",], ["tools",],),).toBe(true,);
  });

  it("denies when one need is missing", () => {
    expect(covers(["tools",], ["tools", "thinking",],),).toBe(false,);
  });

  it("admits an empty need list and denies unknown tiers", () => {
    expect(covers(["tools",], [],),).toBe(true,);
    expect(covers(undefined, ["tools",],),).toBe(false,);
  });
});

describe("pinnedTo", () => {
  it("returns every profile when unpinned and only the pinned one when set", () => {
    const { factory, } = fakeFactory({ p1: { models: [], }, p2: { models: [], }, },);
    const registry = new ProfileRegistry({ acp: { enabled: true, profiles: [cfg("p1",), cfg("p2",),], }, factory, },);
    expect(pinnedTo(registry, { taskType: "mechanical", needsCapabilities: [], },),).toEqual(["p1", "p2",],);
    expect(pinnedTo(registry, { taskType: "mechanical", needsCapabilities: [], profile: "p2", },),).toEqual(["p2",],);
  });
});

describe("tosDenied", () => {
  it("gates subscription-backed flavors without acknowledgement", () => {
    const gated = cfg("p", { harness: "codex", tosGrayzoneAcknowledged: false, },);
    expect(tosDenied(gated, null,),).toBe(true,);
    expect(tosDenied(cfg("p", { harness: "codex", tosGrayzoneAcknowledged: true, },), null,),).toBe(false,);
  });

  it("leaves api/local flavors ungated", () => {
    expect(tosDenied(cfg("p", { harness: "omp", tosGrayzoneAcknowledged: false, },), null,),).toBe(false,);
  });

  it("lets the effective view override the file flag", () => {
    const file = cfg("p", { harness: "codex", tosGrayzoneAcknowledged: false, },);
    const effective: HarnessAdminSettingsView = {
      enabled: true,
      profiles: [{
        name: "p",
        flavor: "codex",
        transport: "acp",
        tosGrayzoneAcknowledged: true,
        nonprogrammingTosAcknowledged: false,
        tosUses: [],
        enabled: true,
        fileCommandRequired: false,
      },],
    };

    expect(tosDenied(file, effective,),).toBe(false,);
  });
});

describe("costOf", () => {
  it("prefers the caller price over the discovered one", () => {
    expect(costOf(new Map([["m", 1,],],), new Map([["m", 2,],],), "m",),).toBe(1,);
    expect(costOf(new Map(), new Map([["m", 2,],],), "m",),).toBe(2,);
    expect(costOf(new Map(), new Map(), "m",),).toBeUndefined();
  });
});

describe("discoveredCosts", () => {
  it("returns a price map for the admitted candidates", async () => {
    const { factory, } = fakeFactory({ p: { models: ["test/nowhere-1",], }, },);
    const registry = new ProfileRegistry({ acp: { enabled: true, profiles: [cfg("p",),], }, factory, },);
    const prices = await discoveredCosts(registry, [{ profile: "p", tier: "fast", model: "test/nowhere-1", },],);
    expect(prices,).toBeInstanceOf(Map,);
    expect(prices.size,).toBe(0,);
  });
});
