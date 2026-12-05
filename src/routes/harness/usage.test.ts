// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Route tests for the harness usage surface: the admin guard denies
 * non-admins and unauthenticated callers WITHOUT leaking any ledger data,
 * an uncomposed runtime reads 503 (inert when the integration is disabled),
 * and the listing carries the ledger's rolling windows next to the breaker's
 * per-profile state.
 *
 * Resource contract (parallel-safe): the runtime is the per-test composed
 * singleton, reset in beforeEach AND afterEach via resetHarnessRuntime; fake
 * adapters are in-memory. No ports, no sleeps, no fixed paths —
 * order-independent under the parallel runner.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import { fakeFactory, } from "../../integrations/harness/fakes";
import { getHarnessRuntime, initHarnessRuntime, resetHarnessRuntime, } from "../../integrations/harness/runtime";
import { harnessProfileUsage, } from "../../integrations/harness/usage-view";
import { harnessUsageRoutes, } from "./usage";

beforeEach(() => {
  resetHarnessRuntime();
},);

afterEach(() => {
  resetHarnessRuntime();
},);

/** Mount the routes on a fresh app with a fixed role. */
function app(role: string | null,): Elysia {
  const built = new Elysia({},)
    .derive(() => ({ userId: "u1", userRole: role, }))
    .use(harnessUsageRoutes(),);

  return built as unknown as Elysia;
}

/** Hit a path on a fresh mounted app. */
function hit(role: string | null, path: string,): Promise<Response> {
  return app(role,).handle(new Request(`http://localhost${path}`,),);
}

const LIVE: AcpProfileConfig = {
  name: "p",
  command: ["fake", "p",],
  fs: false,
  tiers: { fast: { model: "zai/glm-4.6", capabilities: ["tools",], }, },
};

/** Compose a runtime with one profile that has recorded usage. */
function composeRuntime(): void {
  const { factory, } = fakeFactory({ p: { models: ["zai/glm-4.6",], }, },);
  initHarnessRuntime({ enabled: true, profiles: [LIVE,], }, factory,);
  getHarnessRuntime()?.ledger.record("p", 100,);
}

describe("harnessUsageRoutes", () => {
  it("denies a non-admin", async () => {
    composeRuntime();

    const res = await hit("member", "/api/v1/harness/usage",);
    expect(res.status,).toBe(403,);
  });

  it("denies an unauthenticated caller", async () => {
    composeRuntime();

    const res = await hit(null, "/api/v1/harness/usage",);
    expect(res.status,).toBe(403,);
  });

  it("leaks no ledger data to a denied caller", async () => {
    composeRuntime();

    for (const role of ["member", null,]) {
      const res = await hit(role, "/api/v1/harness/usage",);
      const body = await res.text();
      expect(body,).not.toContain("dispatchesInWindow",);
      expect(body,).not.toContain("tokensInDay",);
      expect(body,).not.toContain("quotaResetAt",);
      expect(body,).not.toContain("breakerOpen",);
      expect(body,).not.toContain("breakerTrips",);
    }
  });

  it("reads 503 when the runtime is not composed", async () => {
    const res = await hit("admin", "/api/v1/harness/usage",);
    expect(res.status,).toBe(503,);
  });

  it("a disabled config composes no runtime, so the surface stays inert", async () => {
    initHarnessRuntime({ enabled: false, profiles: [], },);

    const res = await hit("admin", "/api/v1/harness/usage",);
    expect(res.status,).toBe(503,);
  });

  it("lists each profile's usage windows next to its breaker state", async () => {
    composeRuntime();

    const res = await hit("admin", "/api/v1/harness/usage",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      items: Array<{
        profile: string;
        dispatchesInWindow: number;
        tokensInDay: number;
        quotaResetAt: number | null;
        quotaSurface: string;
        breakerOpen: boolean;
        breakerCooldownRemainingMs: number;
        breakerTrips: number;
        tokensPerDayCap: number | null;
        remainingTokensInDay: number | null;
        rpmCap: number | null;
        remainingDispatches: number | null;
      }>;
    };

    expect(body.items,).toEqual([
      {
        profile: "p",
        dispatchesInWindow: 1,
        tokensInDay: 100,
        quotaResetAt: null,
        quotaSurface: "omp-ext",
        breakerOpen: false,
        breakerCooldownRemainingMs: 0,
        breakerTrips: 0,
        tokensPerDayCap: null,
        remainingTokensInDay: null,
        rpmCap: null,
        remainingDispatches: null,
      },
    ],);
  });

  it("derives remaining budget from configured caps minus recorded usage", () => {
    const limited: AcpProfileConfig = {
      ...LIVE,
      limits: { rpm: 5, tokensPerDay: 250, },
    };

    const { factory, } = fakeFactory({ p: { models: ["zai/glm-4.6",], }, },);
    initHarnessRuntime({ enabled: true, profiles: [limited,], }, factory,);
    getHarnessRuntime()?.ledger.record("p", 100,);
    getHarnessRuntime()?.ledger.record("p", 0,);
    getHarnessRuntime()?.ledger.record("p", 0,);

    const row = harnessProfileUsage(getHarnessRuntime()!,)[0]!;
    expect(row.tokensPerDayCap,).toBe(250,);
    expect(row.remainingTokensInDay,).toBe(150,);
    expect(row.rpmCap,).toBe(5,);
    expect(row.remainingDispatches,).toBe(2,);
  });

  it("an exhausted provider report reaches the ledger and the usage view", async () => {
    const { factory, } = fakeFactory({
      p: {
        models: ["zai/glm-4.6",],
        quotaSurface: "omp-ext",
        usageReports: [{
          providerId: "zai",
          status: "exhausted",
          remainingFraction: 0,
          resetsAt: "2099-01-01T00:00:00.000Z",
        },],
      },
    },);

    initHarnessRuntime({ enabled: true, profiles: [LIVE,], }, factory,);
    const runtime = getHarnessRuntime()!;
    await runtime.selector.select({ taskType: "mechanical", needsCapabilities: [], },);

    const row = harnessProfileUsage(runtime,)[0]!;
    expect(row.quotaResetAt,).not.toBeNull();
    expect(row.quotaResetAt!,).toBeGreaterThan(Date.now(),);
  });

  it("a live connection's quota surface wins; unprobed profiles fall back to their flavor's", async () => {
    // p: omp flavor (omitted harness → omp), probed with an ext-publishing fake.
    // q: opencode flavor, configured but never probed — static fallback.
    const { factory, } = fakeFactory({
      p: { models: ["zai/glm-4.6",], quotaSurface: "omp-ext", },
    },);

    const q: AcpProfileConfig = {
      name: "q",
      command: ["fake", "q",],
      harness: "opencode",
      tiers: { fast: { model: "anthropic/claude-sonnet-4-5", capabilities: [], }, },
    };

    initHarnessRuntime({ enabled: true, profiles: [LIVE, q,], }, factory,);
    await getHarnessRuntime()?.registry.ensureProbed("p",);

    const runtime = getHarnessRuntime();
    expect(runtime,).not.toBeNull();
    if (!runtime) { return; }

    const rows = harnessProfileUsage(runtime,);
    expect(rows.find((row,) => row.profile === "p")?.quotaSurface,).toBe("omp-ext",);
    expect(rows.find((row,) => row.profile === "q")?.quotaSurface,).toBe("none",);
  });

  it("a phantom ledger row (profile left the config) declares no surface", () => {
    // "ghost" is never configured; a ledger record for it is a phantom row.
    // No connection, no configured flavor — the row must not inherit the
    // default flavor's "omp-ext".
    const { factory, } = fakeFactory({
      p: { models: ["zai/glm-4.6",], quotaSurface: "omp-ext", },
    },);

    initHarnessRuntime({ enabled: true, profiles: [LIVE,], }, factory,);

    getHarnessRuntime()?.ledger.record("ghost", 5,);

    const rows = harnessProfileUsage(getHarnessRuntime()!,);

    expect(rows.find((row,) => row.profile === "ghost")?.quotaSurface,).toBe("none",);
    expect(rows.find((row,) => row.profile === "p")?.quotaSurface,).toBe("omp-ext",);
  });

  it("reports a tripped breaker as open with its cooldown", async () => {
    composeRuntime();
    const runtime = getHarnessRuntime();
    for (let i = 0; i < 3; i++) { runtime?.breaker.onFailure("p",); }

    const res = await hit("admin", "/api/v1/harness/usage",);
    const body = await res.json() as { items: Array<{ breakerOpen: boolean; breakerTrips: number }> };
    expect(body.items[0]?.breakerOpen,).toBe(true,);
    expect(body.items[0]?.breakerTrips,).toBe(1,);
  });

  it("counts every trip, not just the current one", async () => {
    composeRuntime();
    const runtime = getHarnessRuntime();
    // Two trips: the breaker opens, a success closes it, then it opens again.
    for (let i = 0; i < 3; i++) { runtime?.breaker.onFailure("p",); }
    runtime?.breaker.onSuccess("p",);
    for (let i = 0; i < 3; i++) { runtime?.breaker.onFailure("p",); }

    const res = await hit("admin", "/api/v1/harness/usage",);
    const body = await res.json() as { items: Array<{ breakerTrips: number }> };
    expect(body.items[0]?.breakerTrips,).toBe(2,);
  });

  it("the shared read view carries the same rows as the endpoint", async () => {
    composeRuntime();
    const runtime = getHarnessRuntime();
    expect(runtime,).not.toBeNull();
    if (!runtime) { return; }

    const rows = harnessProfileUsage(runtime,);
    expect(rows.map((row,) => row.profile),).toEqual(["p",],);
    expect(rows[0]?.dispatchesInWindow,).toBe(1,);
    expect(rows[0]?.tokensInDay,).toBe(100,);
  });
});
