// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { createLogger, } from "../logger";
import { setHarnessFetch, } from "./harness-client";
import { harnessLedger, harnessMetrics, harnessUsageAggregate, } from "./harness-telemetry";

createLogger({ level: "error", },);

const originalFetch = globalThis.fetch;
const originalBase = process.env.LOOP_LORE_API_BASE_URL;

afterEach(() => {
  setHarnessFetch(originalFetch,);
  if (originalBase === undefined) { delete process.env.LOOP_LORE_API_BASE_URL; }
  else { process.env.LOOP_LORE_API_BASE_URL = originalBase; }
},);

describe("harness-telemetry wrappers", () => {
  it("calls the ledger and usage aggregate JSON routes with the bearer token", async () => {
    const calls: { url: string; auth: string | null }[] = [];
    process.env.LOOP_LORE_API_BASE_URL = "http://harness.test";
    setHarnessFetch(
      (async (input: string | URL | Request, init?: RequestInit,) => {
        calls.push({
          url: String(input,),
          auth: new Headers(init?.headers,).get("authorization",),
        },);

        return Response.json({ items: [], },);
      }) as unknown as typeof fetch,
    );

    expect((await harnessLedger({ token: "tok", },)).ok,).toBe(true,);
    expect((await harnessUsageAggregate({ token: "tok", },)).ok,).toBe(true,);
    expect(calls,).toEqual([
      { url: "http://harness.test/api/v1/harness/ledger", auth: "Bearer tok", },
      { url: "http://harness.test/api/v1/harness/usage/aggregate", auth: "Bearer tok", },
    ],);
  });

  it("returns the raw Prometheus metrics text without JSON parsing", async () => {
    process.env.LOOP_LORE_API_BASE_URL = "http://harness.test";
    const body = '# TYPE harness_dispatches_total counter\nharness_dispatches_total{profile="omp"} 1\n';
    setHarnessFetch(
      (async () => new Response(body, { status: 200, },)) as unknown as typeof fetch,
    );

    expect(await harnessMetrics({ token: "tok", },),).toEqual({ ok: true, data: body, },);
  });

  it("surfaces the server error when metrics is not composed", async () => {
    process.env.LOOP_LORE_API_BASE_URL = "http://harness.test";
    setHarnessFetch(
      (async () =>
        Response.json({ error: "harness runtime is not composed", }, { status: 503, },)) as unknown as typeof fetch,
    );

    expect(await harnessMetrics({ token: "tok", },),).toEqual({
      ok: false,
      error: "harness runtime is not composed",
      status: 503,
    },);
  });
});
