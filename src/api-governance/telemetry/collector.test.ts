// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Metrics collector + Prometheus rendering tests (epic-api-telemetry). */
import { afterEach, describe, expect, test, } from "bun:test";
import { MetricsCollector, } from "./collector";
import { exportOtlp, renderMetricsJsonLines, renderOtlp, } from "./otlp";
import { renderPrometheus, } from "./prometheus";

describe("MetricsCollector", () => {
  test("tracks requests, errors, and latency quantiles per route", () => {
    const c = new MetricsCollector();
    c.recordRequest("/api/v1/chats/:id", 200, 10,);
    c.recordRequest("/api/v1/chats/:id", 200, 30,);
    c.recordRequest("/api/v1/chats/:id", 500, 20,);
    const snap = c.snapshot();
    const route = snap.routes.find((r,) => r.route === "/api/v1/chats/:id")!;
    expect(route.requests,).toBe(3,);
    expect(route.errors,).toBe(1,);
    expect(route.p50,).toBeGreaterThan(0,);
    expect(route.p95,).toBeGreaterThanOrEqual(route.p50,);
  });

  test("counts 429s into the rate_limited_total counter", () => {
    const c = new MetricsCollector();
    c.recordRequest("/api/v1/x", 429, 5,);
    expect(c.snapshot().counters["rate_limited_total"],).toBe(1,);
  });

  test("latency ring buffer is capped", () => {
    const c = new MetricsCollector();
    for (let i = 0; i < 600; i++) { c.recordRequest("/r", 200, 1,); }
    expect(c.snapshot().routes[0]!.requests,).toBe(600,);
  });
});

describe("renderPrometheus", () => {
  test("renders exposition format with escaped labels", () => {
    const c = new MetricsCollector();
    c.recordRequest("/api/v1/chats/:id", 200, 12,);
    c.increment("rate_limited_total", 2,);
    const out = renderPrometheus(c,);
    expect(out,).toContain("loop_lore_uptime_seconds",);
    expect(out,).toContain('loop_lore_route_requests_total{route="/api/v1/chats/:id"} 1',);
    expect(out,).toContain("loop_lore_rate_limited_total 2",);
    expect(out.endsWith("\n",),).toBe(true,);
  });
});

describe("renderOtlp", () => {
  test("renders vendor-neutral OTLP JSON read from the shared collector", () => {
    const c = new MetricsCollector();
    c.recordRequest("/api/v1/chats/:id", 500, 12,);
    c.increment("rate_limited_total", 2,);
    const payload = JSON.parse(renderOtlp(c,),);
    const resourceMetrics = payload.resourceMetrics[0];
    expect(resourceMetrics.resource.attributes,).toEqual([
      { key: "service.name", value: "loop-lore", },
    ],);

    const metrics = resourceMetrics.scopeMetrics[0].metrics;
    const requests = metrics.find((m: { name: string },) => m.name === "loop_lore.route.requests");
    expect(requests.points[0].attributes,).toEqual({ route: "/api/v1/chats/:id", },);
    expect(requests.points[0].value,).toBe(1,);
    expect(metrics.find((m: { name: string },) => m.name === "loop_lore.route.errors").points[0].value,).toBe(1,);
    expect(metrics.find((m: { name: string },) => m.name === "loop_lore.rate_limited_total").points[0].value,).toBe(2,);
  });

  test("JSON-lines export emits one parseable record per snapshot row", () => {
    const c = new MetricsCollector();
    c.recordRequest("/r", 200, 5,);
    c.increment("custom", 3,);
    const lines = renderMetricsJsonLines(c,).trim().split("\n",).map((l: string,) => JSON.parse(l,));
    expect(
      lines.some((l: { kind: string; route?: string; requests?: number },) =>
        l.kind === "route" && l.route === "/r" && l.requests === 1
      ),
    ).toBe(true,);

    expect(
      lines.some((l: { kind: string; name?: string; value?: number },) =>
        l.kind === "counter" && l.name === "custom" && l.value === 3
      ),
    ).toBe(true,);
  });
});

const OTLP_ENABLED_KEY = "TELEMETRY_OTLP_ENABLED";
const OTLP_ENDPOINT_KEY = "TELEMETRY_OTLP_ENDPOINT";

afterEach(() => {
  delete process.env[OTLP_ENABLED_KEY];
  delete process.env[OTLP_ENDPOINT_KEY];
},);

describe("exportOtlp", () => {
  test("POSTs the collector snapshot when opted in", async () => {
    process.env[OTLP_ENABLED_KEY] = "1";
    process.env[OTLP_ENDPOINT_KEY] = "http://collector.local:4318/v1/metrics";
    const c = new MetricsCollector();
    c.recordRequest("/api/v1/chats/:id", 500, 12,);
    let posted: { url?: string; init?: RequestInit } = {};
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit,) => {
      posted = { url: String(input,), init, };
      return new Response("ok", { status: 200, },);
    }) as unknown as typeof fetch;

    expect(await exportOtlp(c, fetchImpl,),).toBe(true,);
    expect(posted.url,).toBe("http://collector.local:4318/v1/metrics",);
    expect(posted.init?.method,).toBe("POST",);
    expect((posted.init?.headers as Headers).get("content-type",),).toBe("application/json",);
    expect(String(posted.init?.body,),).toContain("loop_lore.route.requests",);
  });

  test("skips the POST when the flag is off or the endpoint is unset", async () => {
    const c = new MetricsCollector();
    c.recordRequest("/r", 200, 1,);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("ok", { status: 200, },);
    }) as unknown as typeof fetch;

    process.env[OTLP_ENABLED_KEY] = "0";
    process.env[OTLP_ENDPOINT_KEY] = "http://collector.local:4318";
    expect(await exportOtlp(c, fetchImpl,),).toBe(false,);

    process.env[OTLP_ENABLED_KEY] = "1";
    delete process.env[OTLP_ENDPOINT_KEY];
    expect(await exportOtlp(c, fetchImpl,),).toBe(false,);
    expect(calls,).toBe(0,);
  });
});
