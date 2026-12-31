// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Read-only admin dashboard: status-only sections, 403 line, no secrets. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { ADMIN_ONLY, setFetch, } from "./admin-status-api";
import { AdminStatusOverlay, } from "./admin-status-overlay";
import { API_BASE, } from "./chat";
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

function stubAdmin(
  result: (url: string, options?: SafeFetchOptions,) => Promise<FetchResult<unknown>>,
): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
      result(url, options,) as Promise<FetchResult<T>>,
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

/** One section payload for the six overview GETs, with a caller-set user count. */
function overviewFor(url: string, users: number,): Promise<FetchResult<unknown>> {
  if (url.includes("/admin/stats",)) {
    return ok({ users, chats: 3, messages: 4, characters: 5, assets: 6, worlds: 7, },);
  }

  if (url.endsWith("/api/health",)) { return ok({ status: "ok", uptime: 42, providers: [], },); }
  if (url.includes("/watchdog/events",)) { return ok({ state: "idle", events: [], },); }
  if (url.includes("/cron/jobs",)) {
    return ok([{ name: "cleanup", schedule: "* * * * *", enabled: true, runCount: 2, },],);
  }

  if (url.includes("/nsfw/moderation/flags",)) { return ok({ flags: [], total: 0, },); }
  return ok({ total: 1, aggregates: [], },);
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

      if (url.includes("/nsfw/moderation/flags",)) { return ok({ flags: [], total: 0, },); }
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

  it("renders the moderation block with reasons and the web review path", async () => {
    stubAdmin((url,) => {
      if (url.includes("/nsfw/moderation/flags",)) {
        return ok({
          flags: [
            {
              id: "f1",
              contentType: "message",
              flagReason: "explicit content {b}",
              status: "pending",
              resolution: null,
              resolvedBy: null,
              resolvedAt: null,
              reporterHash: "deadbeef",
              createdAt: "2026-12-31",
            },
            {
              id: "f2",
              contentType: "world",
              flagReason: "age gate bypass",
              status: "pending",
              resolution: null,
              resolvedBy: null,
              resolvedAt: null,
              reporterHash: "cafebabe",
              createdAt: "2026-12-31",
            },
          ],
          total: 2,
        },);
      }

      return overviewFor(url, 2,);
    },);

    stubUsage();
    const overlay = new AdminStatusOverlay({ sessionToken: "tok", getViewportRows: () => 30, },);
    overlay.show();
    await flush();
    const rows = overlay.render(90,).join("\n",);

    expect(rows,).toContain("Moderation: 2 pending",);
    expect(rows,).toContain("message: explicit content {b}",);
    expect(rows,).toContain("world: age gate bypass",);
    expect(rows,).toContain("/views/nsfw-moderation",);
    expect(rows,).not.toContain("deadbeef",);
    expect(rows,).not.toContain("cafebabe",);
  });

  it("degrades a failed moderation read to its own error line", async () => {
    stubAdmin((url,) => url.includes("/nsfw/moderation/flags",) ? fail(500,) : overviewFor(url, 0,));
    stubUsage();
    const overlay = new AdminStatusOverlay({ sessionToken: "tok", getViewportRows: () => 30, },);
    overlay.show();
    await flush();
    const rows = overlay.render(90,).join("\n",);
    expect(rows,).toContain("Moderation: HTTP 500",);
    expect(rows,).toContain("Overview: users 0",);
    expect(rows,).not.toContain("server body",);
  });

  it("keeps one credential-free admin URL with the effective API base", () => {
    const saved = process.env.LOOP_LORE_API_BASE_URL;
    process.env.LOOP_LORE_API_BASE_URL = "http://example.invalid:4321";
    try {
      const overlay = new AdminStatusOverlay({},);
      const footers = overlay.render(90,).filter((row,) => row.includes("/admin",));
      expect(footers,).toHaveLength(1,);
      expect(footers[0],).toContain("http://example.invalid:4321/admin",);
      expect(footers[0],).not.toContain("Bearer",);
    } finally {
      if (saved === undefined) { delete process.env.LOOP_LORE_API_BASE_URL; }
      else { process.env.LOOP_LORE_API_BASE_URL = saved; }
    }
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

  it("keeps the full admin URL in a persistent footer", async () => {
    stubAdmin((url,) => overviewFor(url, 2,));
    stubUsage();
    const overlay = new AdminStatusOverlay();
    overlay.show();
    await flush();
    expect(overlay.render(90,).join("\n",),).toContain(`${API_BASE}/admin`,);
  });

  it("runs a cron job only after an explicit y confirmation", async () => {
    const runCalls: { url: string; options?: SafeFetchOptions }[] = [];
    stubAdmin((url, options,) => {
      if (options?.method === "POST") {
        runCalls.push({ url, options, },);
        return ok({ name: "cleanup", result: { secret: "SECRET-RUN", }, },);
      }

      return overviewFor(url, 2,);
    },);

    stubUsage();
    const overlay = new AdminStatusOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();
    expect(runCalls,).toHaveLength(0,);

    overlay.handleInput("1",);
    expect(overlay.render(90,).join("\n",),).toContain("Run cron cleanup? y: confirm",);
    expect(runCalls,).toHaveLength(0,);

    overlay.handleInput("y",);
    await flush();
    expect(runCalls,).toHaveLength(1,);
    expect(runCalls[0]!.url,).toContain("/api/v1/admin/cron/jobs/cleanup/run",);
    expect(runCalls[0]!.options?.auth,).toEqual({ sessionToken: "tok", },);
    const rows = overlay.render(90,).join("\n",);
    expect(rows,).toContain("Cron cleanup: triggered",);
    expect(rows,).not.toContain("SECRET-RUN",);
  });

  it("cancels a pending cron run without writing", async () => {
    const runCalls: string[] = [];
    stubAdmin((url, options,) => {
      if (options?.method === "POST") { runCalls.push(url,); }
      return overviewFor(url, 2,);
    },);

    stubUsage();
    const overlay = new AdminStatusOverlay({ sessionToken: "tok", },);
    overlay.show();
    await flush();

    overlay.handleInput("1",);
    overlay.handleInput("n",);
    await flush();
    expect(runCalls,).toEqual([],);
    expect(overlay.render(90,).join("\n",),).not.toContain("y: confirm",);
  });

  it("drops a stale refresh result and a refresh finishing while hidden", async () => {
    const gates = [Promise.withResolvers<FetchResult<unknown>>(), Promise.withResolvers<FetchResult<unknown>>(),];
    let statsCall = 0;
    stubAdmin((url,) =>
      url.includes("/admin/stats",) ? gates[Math.min(statsCall++, 1,)]!.promise : overviewFor(url, 0,)
    );

    stubUsage();
    const overlay = new AdminStatusOverlay();
    overlay.show();
    await flush();

    const pending = overlay.refresh();
    gates[1]!.resolve(ok({ users: 42, chats: 3, messages: 4, characters: 5, assets: 6, worlds: 7, },),);
    await pending;
    await flush();
    expect(overlay.render(90,).join("\n",),).toContain("users 42",);

    gates[0]!.resolve(ok({ users: 7, chats: 3, messages: 4, characters: 5, assets: 6, worlds: 7, },),);
    await flush();
    const rows = overlay.render(90,).join("\n",);
    expect(rows,).toContain("users 42",);
    expect(rows,).not.toContain("users 7",);

    const hiddenGate = Promise.withResolvers<FetchResult<unknown>>();
    stubAdmin((url,) => url.includes("/admin/stats",) ? hiddenGate.promise : overviewFor(url, 0,));
    let repaints = 0;
    const hidden = new AdminStatusOverlay({
      onRequestRender: () => {
        repaints++;
      },
    },);

    hidden.show();
    const beforeResolve = repaints;
    hidden.hide();
    hiddenGate.resolve(ok({ users: 99, chats: 3, messages: 4, characters: 5, assets: 6, worlds: 7, },),);
    await flush();
    expect(hidden.render(90,).join("\n",),).not.toContain("users 99",);
    expect(repaints,).toBe(beforeResolve + 1,);
  });
});
