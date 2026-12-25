// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * OTLP-shaped JSON metrics sink beside the Prometheus renderer. Reads the
 * same MetricsCollector — it is an export format, not a second source of
 * truth (epic-http-protocol-features amendment).
 *
 * Native minimal serializer: no upstream SDK, wire schema or collector config
 * is vendored. The OTLP endpoint is an operator-provided URL documented in
 * docs/research/otel-vs-custom-telemetry-decision.md, never shipped here.
 * JSON-lines output is for log shipping; structured audit records stay in
 * src/routes/admin/audit.ts and .plan/tickets/FEAT-queryable-audit-store.md
 * (Done).
 */
import { loadTelemetryConfig, } from "../../telemetry/config";
import { proxyForUrl, safeFetch, safeJsonStringify, } from "../../utils";
import type { MetricsCollector, } from "./collector";

const SERVICE_NAME = "loop-lore";
const SCOPE_NAME = "loop-lore.api-governance";

function toJson(value: unknown,): string {
  const result = safeJsonStringify(value,);
  if (!result.ok) { throw new Error("telemetry snapshot is not JSON-serializable",); }
  return result.value;
}

/**
 * Render a collector snapshot as an OTLP/HTTP-style JSON metrics payload.
 * Attributes are vendor-neutral (route, quantile, counter name only).
 * @param collector - the shared in-process collector
 * @returns a JSON string ready to POST to an operator-provided OTLP endpoint
 */
export function renderOtlp(collector: MetricsCollector,): string {
  const snap = collector.snapshot();
  const metrics = [
    {
      name: "loop_lore.route.requests",
      unit: "1",
      points: snap.routes.map((r,) => ({ attributes: { route: r.route, }, value: r.requests, })),
    },
    {
      name: "loop_lore.route.errors",
      unit: "1",
      points: snap.routes.map((r,) => ({ attributes: { route: r.route, }, value: r.errors, })),
    },
    {
      name: "loop_lore.route.latency_ms",
      unit: "ms",
      points: snap.routes.flatMap((r,) => [
        { attributes: { route: r.route, quantile: 0.5, }, value: r.p50, },
        { attributes: { route: r.route, quantile: 0.95, }, value: r.p95, },
      ]),
    },
    ...Object.entries(snap.counters,).map(([name, value,],) => ({
      name: `loop_lore.${name}`,
      unit: "1",
      points: [{ attributes: {}, value, },],
    })),
  ];

  return toJson({
    resourceMetrics: [{
      resource: { attributes: [{ key: "service.name", value: SERVICE_NAME, },], },
      scopeMetrics: [{ scope: { name: SCOPE_NAME, }, metrics, },],
    },],
  },);
}

/**
 * Render the same snapshot as JSON-lines (one object per line) for log
 * shipping. Audit-grade who/what/result records remain in the audit store.
 * @param collector - the shared in-process collector
 * @returns newline-terminated JSON-lines string
 */
export function renderMetricsJsonLines(collector: MetricsCollector,): string {
  const snap = collector.snapshot();
  const lines = [
    toJson({ kind: "uptime", service: SERVICE_NAME, uptimeSec: snap.uptimeSec, },),
    ...snap.routes.map((r,) =>
      toJson({
        kind: "route",
        route: r.route,
        requests: r.requests,
        errors: r.errors,
        p50Ms: r.p50,
        p95Ms: r.p95,
      },)
    ),
    ...Object.entries(snap.counters,).map(([name, value,],) => toJson({ kind: "counter", name, value, },)),
  ];

  return `${lines.join("\n",)}\n`;
}

/**
 * Export the snapshot to the operator-provided OTLP endpoint. Best-effort:
 * opt-in, never throws, bounded by safeFetch timeout and manual redirect
 * policy (no redirect-driven SSRF).
 * @param collector - the shared in-process collector
 * @param fetchImpl - optional fetch seam for tests
 * @returns true when a POST was accepted, false when skipped or failed
 */
export async function exportOtlp(
  collector: MetricsCollector,
  fetchImpl?: typeof fetch,
): Promise<boolean> {
  const { otlpEnabled, otlpEndpoint, } = loadTelemetryConfig();
  if (!otlpEnabled || !otlpEndpoint) { return false; }

  const result = await safeFetch(otlpEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: renderOtlp(collector,),
    parseJson: false,
    timeout: 5_000,
    maxSize: 4_096,
    proxy: proxyForUrl(otlpEndpoint,),
    fetchImpl,
  },);

  return result.ok;
}
