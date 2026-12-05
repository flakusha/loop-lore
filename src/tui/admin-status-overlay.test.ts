// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Read-only admin dashboard: status-only sections, 403 line, no secrets. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { ADMIN_ONLY, setFetch, } from "./admin-status-api";
import { AdminStatusOverlay, } from "./admin-status-overlay";
import { setFetch as setHarnessFetch, } from "./harness/api";

const flush = (): Promise<void> => {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setImmediate(resolve,);
  return promise;
};

function ok<T,>(data: T,): Promise<FetchResult<T>> {
  return Promise.resolve({ ok: true, data, status: 200, headers: new Headers(), },);
}

function fail(status: number,): Promise<FetchResult<never>> {
  return Promise.resolve({ ok: false, error: new Error("server body",), status, headers: new Headers(), },);
}

function stubAdmin(result: (url: string,) => Promise<FetchResult<unknown>>,): void {
  setFetch(
    <T,>(url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> => result(url,) as Promise<FetchResult<T>>,
  );
}

function stubUsage(): void {
  setHarnessFetch(
    <T,>() =>
      ok({
        items: [{
          profile: "codex",
          dispatchesInWindow: 1,
          tokensInDay: 10,
          quotaResetAt: null,
          quotaSurface: "none",
          breakerOpen: false,
          breakerCooldownRemainingMs: 0,
          breakerTrips: 0,
          tokensPerDayCap: 100,
          remainingTokensInDay: 90,
          rpmCap: 10,
          remainingDispatches: 9,
        },],
      },) as Promise<FetchResult<T>>,
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  setHarnessFetch(safeFetch,);
},);

describe("AdminStatusOverlay", () => {
  it("renders counts and states without config values or secrets", async () => {
    stubAdmin((url,) => {
      if (url.includes("/admin/stats",)) {
        return ok({ users: 2, chats: 3, messages: 4, characters: 5, assets: 6, worlds: 7, },);
      }

      if (url.endsWith("/api/health",)) { return ok({ status: "ok", uptime: 42, providers: [], },); }
      if (url.includes("/watchdog/events",)) {
        return ok({ state: "idle", events: [{ at_ms: 1, decision_kind: "escalate", },], },);
      }

      if (url.includes("/cron/jobs",)) {
        return ok([{
          name: "cleanup",
          schedule: "* * * * *",
          enabled: true,
          runCount: 2,
          lastError: "SECRET-CRON",
        },],);
      }

      return ok({
        total: 1,
        aggregates: [{ task: "chat", totalCalls: 1, failureCount: 0, avgLatencyMs: 5, },],
        events: [],
      },);
    },);

    stubUsage();

    const overlay = new AdminStatusOverlay({ sessionToken: "tok", getViewportRows: () => 20, },);
    overlay.show();
    await flush();
    const rows = overlay.render(90,).join("\n",);

    expect(rows,).toContain("Overview: users 2",);
    expect(rows,).toContain("Health: ok | uptime 42s",);
    expect(rows,).toContain("Watchdog: idle",);
    expect(rows,).toContain("Cron: 1 jobs",);
    expect(rows,).toContain("Aux telemetry: 1 calls",);
    expect(rows,).toContain("Usage",);
    expect(rows,).toContain("codex",);
    expect(rows,).not.toContain("SECRET-CRON",);
    expect(rows,).not.toContain("Bearer",);
  });

  it("degrades a non-admin to one clean line", async () => {
    stubAdmin(() => fail(403,));
    stubUsage();
    const overlay = new AdminStatusOverlay({ sessionToken: "user-tok", },);
    overlay.show();
    await flush();
    const rows = overlay.render(80,).join("\n",);
    expect(rows,).toContain(ADMIN_ONLY,);
    expect(rows,).not.toContain("HTTP 403",);
    expect(rows,).not.toContain("user-tok",);
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
  });

  it("treats a harness 403 as the same single denied line", async () => {
    stubAdmin(() => fail(500,));
    setHarnessFetch(
      <T,>() =>
        Promise.resolve({
          ok: false,
          error: new Error("admin only",),
          status: 403,
          headers: new Headers(),
        },) as Promise<FetchResult<T>>,
    );

    const overlay = new AdminStatusOverlay({ sessionToken: "user-tok", },);
    overlay.show();
    await flush();
    const rows = overlay.render(80,).join("\n",);
    expect(rows,).toContain(ADMIN_ONLY,);
    expect(rows,).not.toContain("HTTP 500",);
    expect(rows,).not.toContain("user-tok",);
  });
});
