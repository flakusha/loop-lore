// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the Prometheus metrics endpoint.
 *
 * `/metrics` is opt-in via `config.observability.metrics.enabled` (default off).
 * When disabled, the route is unmounted (404). When enabled, it returns 200
 * with `text/plain` Prometheus exposition format containing process gauges.
 * No auth; no secrets or identifiers are exposed.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Config, ObservabilityConfig, } from "../config/schema";
import type { AcpProfileConfig, } from "../config/schema/harness";
import { fakeFactory, } from "../integrations/harness/fakes";
import { getHarnessRuntime, initHarnessRuntime, resetHarnessRuntime, } from "../integrations/harness/runtime";
import {
  GAME_STATE_RESULTS,
  recordGameStateBlock,
  recordWorldEvent,
  resetCanvasCounters,
} from "../observability/canvas-counters";
import {
  recordRagEmbedFailure,
  recordRagIngest,
  recordRagRetrieve,
  resetRagCounters,
} from "../observability/rag-counters";
import { canvasMetricsBlock, ragMetricsBlock, } from "./harness/prometheus";
import { metricsRoutes, renderMetrics, } from "./metrics";

// The harness runtime is a process singleton: reset it around every test so
// the composed/reset state cannot leak into a sibling test file.
beforeEach(() => {
  resetHarnessRuntime();
  resetCanvasCounters();
},);

afterEach(() => {
  resetHarnessRuntime();
  resetCanvasCounters();
},);

const LIVE: AcpProfileConfig = {
  name: "p",
  command: ["fake", "p",],
  tiers: { fast: { model: "zai/glm-4.6", capabilities: ["tools",], }, },
};

/** Compose a harness runtime so the harness block renders. */
function composeRuntime(): void {
  const { factory, } = fakeFactory({ p: { models: ["zai/glm-4.6",], }, },);
  initHarnessRuntime({ enabled: true, profiles: [LIVE,], }, factory,);
}

function configWith(metricsEnabled: boolean,): Config {
  const observability: ObservabilityConfig = {
    health: { liveness: false, readiness: false, },
    metrics: { enabled: metricsEnabled, },
    telemetry: { piiSecret: "", },
  };

  return { observability, } as Config;
}

describe("metricsRoutes", () => {
  test("disabled by default: /metrics returns 404", async () => {
    const app = metricsRoutes({ config: configWith(false,), },);
    const res = await app.handle(new Request("http://localhost/metrics",),);
    expect(res.status,).toBe(404,);
  });

  test("enabled: /metrics returns 200 with Prometheus text format", async () => {
    const app = metricsRoutes({ config: configWith(true,), },);
    const res = await app.handle(new Request("http://localhost/metrics",),);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toStartWith("text/plain",);
    const body = await res.text();
    expect(body,).toContain("# HELP",);
    expect(body,).toContain("# TYPE",);
    expect(body,).toContain("loop_lore_process_uptime_seconds",);
    expect(body,).toContain("loop_lore_process_resident_memory_bytes",);
  });

  test("enabled: response is parseable Prometheus exposition", async () => {
    const app = metricsRoutes({ config: configWith(true,), },);
    const res = await app.handle(new Request("http://localhost/metrics",),);
    const body = await res.text();
    const metricLines = body
      .split("\n",)
      .filter((l: string,) => l.length > 0 && !l.startsWith("#",));

    expect(metricLines.length,).toBeGreaterThan(0,);
    for (const line of metricLines) {
      const parts = line.split(/\s+/,);
      expect(parts.length,).toBe(2,);
      expect(Number.isNaN(Number(parts[1] ?? "",),),).toBe(false,);
    }
  });

  test("enabled: metrics route is mounted (not hidden)", async () => {
    const app = metricsRoutes({ config: configWith(true,), },);
    const res = await app.handle(new Request("http://localhost/metrics",),);
    expect(res.status,).toBe(200,);
  });
});

describe("renderMetrics", () => {
  test("includes expected gauge families", () => {
    const out = renderMetrics();
    const names = [
      "loop_lore_process_uptime_seconds",
      "loop_lore_process_resident_memory_bytes",
      "loop_lore_process_heap_total_bytes",
      "loop_lore_process_heap_used_bytes",
      "loop_lore_process_cpu_user_microseconds",
      "loop_lore_process_cpu_system_microseconds",
    ];

    for (const name of names) {
      expect(out,).toContain(name,);
    }
  });

  test("every metric family has HELP, TYPE, and a numeric value line", () => {
    const out = renderMetrics();
    const families = out.split("\n# HELP ",).filter((s: string,) => s.length > 0);
    expect(families.length,).toBeGreaterThan(0,);
    for (const fam of families) {
      const block = fam.startsWith("# HELP ",) ? fam : "# HELP " + fam;
      const lines = block.split("\n",).filter((l: string,) => l.length > 0);
      expect(lines.length,).toBeGreaterThanOrEqual(3,);
      expect(lines[0],).toStartWith("# HELP",);
      expect(lines[1],).toStartWith("# TYPE",);
      for (const line of lines.slice(2,)) {
        const value = line.split(/\s+/,)[1] ?? "";
        expect(Number.isNaN(Number(value,),),).toBe(false,);
      }
    }
  });

  test("no harness metrics render while no runtime is composed", () => {
    const out = renderMetrics();
    expect(out,).not.toContain("loop_lore_harness_",);
  });

  test("harness metrics render once a runtime is composed", () => {
    composeRuntime();

    const out = renderMetrics();
    for (
      const name of [
        "loop_lore_harness_runs_total",
        "loop_lore_harness_errors_total",
        "loop_lore_harness_spend_usd_total",
        "loop_lore_harness_errors_by_kind_total",
        "loop_lore_harness_breaker_open_profiles",
        "loop_lore_harness_breaker_trips_total",
        "loop_lore_harness_profile_rpm",
        "loop_lore_harness_profile_tokens_per_day",
        "loop_lore_harness_profile_breaker_open",
      ]
    ) {
      expect(out,).toContain(name,);
    }
  });

  test("the harness block stays parseable Prometheus exposition", () => {
    composeRuntime();

    const out = renderMetrics();
    const metricLines = out
      .split("\n",)
      .filter((l: string,) => l.length > 0 && !l.startsWith("#",) && l.includes("loop_lore_harness_",));

    expect(metricLines.length,).toBeGreaterThan(0,);
    for (const line of metricLines) {
      const parts = line.split(/\s+/,);
      expect(parts.length,).toBe(2,);
      expect(Number.isNaN(Number(parts[1] ?? "",),),).toBe(false,);
    }
  });

  test("the trip counter counts every trip, not just the current one", () => {
    composeRuntime();
    const runtime = getHarnessRuntime();
    for (let i = 0; i < 3; i++) { runtime?.breaker.onFailure("p",); }
    runtime?.breaker.onSuccess("p",);
    for (let i = 0; i < 3; i++) { runtime?.breaker.onFailure("p",); }

    const out = renderMetrics();
    expect(out,).toContain('loop_lore_harness_breaker_trips_total{profile="p"} 2',);
  });

  test("a profile that left the config is not named in the exposition", () => {
    composeRuntime();
    // A ledger row for a profile that is no longer configured names something
    // no admin can see — the unauthenticated scrape must not carry it.
    getHarnessRuntime()?.ledger.record("gone", 5,);

    const out = renderMetrics();
    expect(out,).not.toContain("gone",);
    expect(out,).toContain('profile="p"',);
  });

  test("harness families keep the HELP/TYPE/value shape", () => {
    composeRuntime();

    const out = renderMetrics();
    const families = out.split("\n# HELP ",).filter((s: string,) => s.includes("loop_lore_harness_",));
    expect(families.length,).toBeGreaterThan(0,);
    for (const fam of families) {
      const block = fam.startsWith("# HELP ",) ? fam : "# HELP " + fam;
      const lines = block.split("\n",).filter((l: string,) => l.length > 0);
      expect(lines[0],).toStartWith("# HELP",);
      expect(lines[1],).toStartWith("# TYPE",);
      // A labelled family carries one value line per label value.
      expect(lines.length,).toBeGreaterThanOrEqual(3,);
      for (const line of lines.slice(2,)) {
        const value = line.split(/\s+/,)[1] ?? "";
        expect(Number.isNaN(Number(value,),),).toBe(false,);
      }
    }
  });
});

describe("canvas/world counters", () => {
  test("renders both families with fixed allowlisted labels", () => {
    expect(GAME_STATE_RESULTS,).toEqual(["stored", "dropped",],);
    const block = canvasMetricsBlock();
    expect(block,).toContain('loop_lore_game_state_blocks_total{result="stored"} 0',);
    const out = renderMetrics();
    expect(out,).toContain('loop_lore_game_state_blocks_total{result="stored"} 0',);
    expect(out,).toContain('loop_lore_game_state_blocks_total{result="dropped"} 0',);
    for (
      const label of [
        "location:discovered",
        "trade:route",
        "transport:arrived",
        "transport:departed",
        "conditions:changed",
        "resource:extracted",
        "other",
      ]
    ) {
      expect(out,).toContain(`loop_lore_world_events_total{event_type="${label}"} 0`,);
    }
  });

  test("increments only allowlisted labels; unknown text never renders", () => {
    recordGameStateBlock("stored",);
    recordGameStateBlock("dropped",);
    recordWorldEvent("location:discovered",);
    recordWorldEvent("world-abc:prompt text with spaces",);

    const out = renderMetrics();
    expect(out,).toContain('loop_lore_game_state_blocks_total{result="stored"} 1',);
    expect(out,).toContain('loop_lore_game_state_blocks_total{result="dropped"} 1',);
    expect(out,).toContain('loop_lore_world_events_total{event_type="location:discovered"} 1',);
    expect(out,).toContain('loop_lore_world_events_total{event_type="other"} 1',);
    expect(out,).not.toContain("world-abc",);
    expect(out,).not.toContain("prompt text",);
  });

  test("disabled route stays unmounted and exposes no canvas families", async () => {
    const app = metricsRoutes({ config: configWith(false,), },);
    const res = await app.handle(new Request("http://localhost/metrics",),);
    expect(res.status,).toBe(404,);
    const body = await res.text();
    expect(body,).not.toContain("loop_lore_game_state_blocks_total",);
    expect(body,).not.toContain("loop_lore_world_events_total",);
  });
});

describe("rag counters", () => {
  beforeEach(() => {
    resetRagCounters();
  },);

  test("renders count-only families and a labelled latency histogram", () => {
    recordRagIngest(3,);
    recordRagEmbedFailure();
    recordRagRetrieve(12, 2,);
    recordRagRetrieve(1500, 0,);

    const out = renderMetrics();
    expect(out,).toContain("loop_lore_rag_documents_ingested_total 1",);
    expect(out,).toContain("loop_lore_rag_chunks_stored_total 3",);
    expect(out,).toContain("loop_lore_rag_embed_failures_total 1",);
    expect(out,).toContain('loop_lore_rag_retrievals_total{result="hit"} 1',);
    expect(out,).toContain('loop_lore_rag_retrievals_total{result="no_hit"} 1',);
    expect(out,).toContain('loop_lore_rag_retrieve_duration_seconds_bucket{le="0.005"} 0',);
    expect(out,).toContain('loop_lore_rag_retrieve_duration_seconds_bucket{le="0.025"} 1',);
    expect(out,).toContain('loop_lore_rag_retrieve_duration_seconds_bucket{le="+Inf"} 2',);
    expect(out,).toContain("loop_lore_rag_retrieve_duration_seconds_count 2",);
  });

  test("carries no label beyond the fixed result/le allowlists", () => {
    recordRagRetrieve(5, 1,);
    const lines = ragMetricsBlock()
      .split("\n",)
      .filter((line: string,) => line.length > 0 && !line.startsWith("#",));

    expect(lines.length,).toBeGreaterThan(0,);
    for (const line of lines) {
      for (const labels of line.match(/\{[^}]*\}/g,) ?? []) {
        expect(labels,).toMatch(/^\{(le|result)="/,);
      }
    }
  });

  test("disabled route stays unmounted and exposes no rag families", async () => {
    const app = metricsRoutes({ config: configWith(false,), },);
    const res = await app.handle(new Request("http://localhost/metrics",),);
    expect(res.status,).toBe(404,);
    expect(await res.text(),).not.toContain("loop_lore_rag_",);
  });
});
