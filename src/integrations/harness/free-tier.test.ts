// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure free-tier resolver tests. No DB, no ports, no clock, no shared state:
 * every case injects `now`, so cases are order-independent and parallel-safe.
 */
import { describe, expect, it, } from "bun:test";
import { FREE_TIER_TTL_MS, type FreeTierObservation, resolveFreeTier, } from "./free-tier";

const NOW = "2026-12-05T12:00:00.000Z";
const ID = { model: "opencode/zen-free", flavor: "opencode", profile: "p", } as const;
const at = (deltaMs: number,): string => new Date(Date.parse(NOW,) + deltaMs,).toISOString();

/** A fresh live zero-cost observation; cases override only what they test. */
function observation(overrides: Partial<FreeTierObservation> = {},): FreeTierObservation {
  return {
    ...ID,
    source: "harness",
    free: true,
    observedAt: at(-1000,),
    evidenceUrl: "https://opencode.ai/docs/zen",
    ...overrides,
  };
}

describe("resolveFreeTier", () => {
  it("a fresh harness-live zero-cost observation is free", () => {
    const fact = resolveFreeTier({ ...ID, observation: observation(), now: NOW, },);
    expect(fact,).toEqual({
      ...ID,
      free: true,
      source: "harness",
      observedAt: at(-1000,),
      evidenceUrl: "https://opencode.ai/docs/zen",
    },);
  });

  it("a stale harness observation demotes to unknown", () => {
    const fact = resolveFreeTier({
      ...ID,
      observation: observation({ observedAt: at(-(FREE_TIER_TTL_MS + 1),), },),
      now: NOW,
    },);

    expect(fact.free,).toBeNull();
  });

  it("advertised-free but subscription-credit spending is not free", () => {
    const fact = resolveFreeTier({
      ...ID,
      observation: observation({ consumesSubscriptionCredits: true, },),
      now: NOW,
    },);

    expect(fact.free,).toBeNull();
  });

  it("a static-cost observation never claims free", () => {
    const fact = resolveFreeTier({ ...ID, observation: observation({ source: "static", },), now: NOW, },);
    expect(fact.free,).toBeNull();
    expect(fact.source,).toBe("static",);
  });

  it("bare cost-zero from a registered provider is unknown without harness-live evidence", () => {
    const fact = resolveFreeTier({ ...ID, observation: observation({ source: "provider", },), now: NOW, },);
    expect(fact.free,).toBeNull();
    expect(fact.source,).toBe("provider",);
  });

  it("a missing observation is unknown with no source, instant or evidence", () => {
    expect(resolveFreeTier(ID,),).toEqual({
      ...ID,
      free: null,
      source: "none",
      observedAt: null,
      evidenceUrl: null,
    },);
  });

  it("a fresh harness-live known non-zero observation is not free", () => {
    const fact = resolveFreeTier({ ...ID, observation: observation({ free: false, },), now: NOW, },);
    expect(fact.free,).toBe(false,);
  });

  it("uses the injected now, not a clock, and honors an injected TTL", () => {
    const obs = observation();
    // Same observation, a later injected now: past the default window.
    expect(resolveFreeTier({ ...ID, observation: obs, now: at(FREE_TIER_TTL_MS,), },).free,).toBeNull();
    // Still fresh under the default window, stale under a tighter injected one.
    expect(resolveFreeTier({ ...ID, observation: obs, now: NOW, ttlMs: 500, },).free,).toBeNull();
  });
});
