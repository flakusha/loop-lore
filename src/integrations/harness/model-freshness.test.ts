// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fail-closed free admission: a listing price of zero counts only while the
 * live listing is fresh. Pure facts and an injected clock — no I/O.
 */
import { describe, expect, it, } from "bun:test";
import { prognose, } from "./budget-prognosis";
import { confirmedModelCost, HARNESS_MODEL_FRESHNESS_MS, isFreshHarnessModel, } from "./model-freshness";

const NOW = 1_800_000_000_000;
const staticEntry = { source: "static", reason: "listing failed", } as const;
const live = (discoveredAt: number,) => ({ source: "harness", discoveredAt, } as const);
const candidate = (costPer1kTokens: number | undefined,) => ({
  profile: "p",
  tier: "fast",
  model: "vendor/model",
  costPer1kTokens,
  free: true,
} as const);

describe("harness model freshness", () => {
  it("a static fallback never confirms a free price", () => {
    expect(isFreshHarnessModel(staticEntry, NOW,),).toBe(false,);
    expect(isFreshHarnessModel({ source: "static", discoveredAt: NOW, }, NOW,),).toBe(false,);
    expect(confirmedModelCost(staticEntry, 0, NOW,),).toBeUndefined();
  });

  it("a fresh live zero is admitted by the delay-tolerant free rule", () => {
    const price = confirmedModelCost(live(NOW - 1_000,), 0, NOW,);
    expect(price,).toBe(0,);
    expect(prognose({ urgency: "delay-tolerant", complexity: "mechanical", }, [candidate(price,),],),).toEqual({
      fits: true,
      rule: "none",
      order: [candidate(0,),],
    },);

    expect(prognose({ urgency: "urgent", complexity: "mechanical", }, [candidate(price,),],).order,).toEqual([],);
  });

  it("a stale live zero is demoted to unknown", () => {
    const stale = live(NOW - HARNESS_MODEL_FRESHNESS_MS - 1,);
    expect(isFreshHarnessModel(stale, NOW,),).toBe(false,);
    expect(isFreshHarnessModel({ source: "harness", }, NOW,),).toBe(false,);
    expect(confirmedModelCost(stale, 0, NOW,),).toBeUndefined();
  });

  it("a future listing fails closed", () => {
    expect(isFreshHarnessModel(live(NOW + 1,), NOW,),).toBe(false,);
    expect(confirmedModelCost(live(NOW + 1,), 0, NOW,),).toBeUndefined();
  });

  it("nonzero prices survive regardless of provenance", () => {
    expect(confirmedModelCost(staticEntry, 1.5, NOW,),).toBe(1.5,);
    expect(confirmedModelCost(live(0,), 1.5, NOW,),).toBe(1.5,);
  });
});
