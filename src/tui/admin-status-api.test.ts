// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for the five read-only admin GET helpers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import {
  ADMIN_ONLY,
  loadAdminStats,
  loadCronJobs,
  loadHealth,
  loadModerationFlags,
  loadTelemetryAux,
  loadWatchdogEvents,
  runCronJob,
  setFetch,
} from "./admin-status-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];

/** Stub a successful response while recording the exact request options. */
function stub(data: unknown,): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
    },
  );
}

/** Stub a refused response whose body must never reach the UI. */
function refused(status: number,): void {
  setFetch(
    <T,>() =>
      Promise.resolve({
        ok: false,
        error: new Error("body: secret",),
        status,
        headers: new Headers(),
      },) as Promise<FetchResult<T>>,
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

describe("admin-status-api", () => {
  it("loads admin stats with the bearer token", async () => {
    const data = { users: 2, chats: 3, messages: 4, characters: 5, assets: 6, worlds: 7, };
    stub(data,);
    expect(await loadAdminStats("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/stats",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("loads health from the unversioned route", async () => {
    const data = { status: "ok", uptime: 42, providers: [], };
    stub(data,);
    expect(await loadHealth("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/health",);
    expect(calls[0]!.url,).not.toContain("/api/v1",);
  });

  it("loads a bounded watchdog events tail", async () => {
    const data = { state: "idle", events: [{ at_ms: 1, decision_kind: "escalate", },], };
    stub(data,);
    expect(await loadWatchdogEvents("tok", 3,),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/watchdog/events?limit=3",);
  });

  it("loads cron jobs", async () => {
    const data = [{ name: "cleanup", schedule: "* * * * *", enabled: true, runCount: 2, },];
    stub(data,);
    expect(await loadCronJobs("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/cron/jobs",);
  });

  it("loads aggregate-only auxiliary telemetry", async () => {
    const data = { total: 1, aggregates: [], };
    stub(data,);
    expect(await loadTelemetryAux("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/telemetry/aux?aggregate_only=true",);
  });

  it("loads the pending moderation flag queue", async () => {
    const data = {
      flags: [{
        id: "f1",
        contentType: "message",
        flagReason: "explicit content",
        status: "pending",
        resolution: null,
        resolvedBy: null,
        resolvedAt: null,
        reporterHash: "deadbeef",
        createdAt: "2026-12-31",
      },],
      total: 1,
    };

    stub(data,);
    expect(await loadModerationFlags("tok",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/nsfw/moderation/flags?limit=5",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("maps a refused moderation queue read to the admin-only line", async () => {
    refused(403,);
    expect(await loadModerationFlags("user-tok",),).toEqual({
      ok: false,
      error: ADMIN_ONLY,
      status: 403,
    },);
  });

  it("maps a 403 to the single admin-only line without the response body", async () => {
    refused(403,);
    expect(await loadAdminStats("user-tok",),).toEqual({ ok: false, error: ADMIN_ONLY, status: 403, },);
  });

  it("runs a named cron job through POST with the bearer token", async () => {
    const data = { name: "a.job", result: null, };
    stub(data,);
    expect(await runCronJob("tok", "a.job",),).toEqual({ ok: true, data, },);
    expect(calls[0]!.url,).toContain("/api/v1/admin/cron/jobs/a.job/run",);
    expect(calls[0]!.options.method,).toBe("POST",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("maps a refused cron run to the admin-only line", async () => {
    refused(403,);
    expect(await runCronJob("user-tok", "cleanup",),).toEqual({ ok: false, error: ADMIN_ONLY, status: 403, },);
  });
});
