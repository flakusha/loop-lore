// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Live-read bridge tests: stubbed fetch, scrubbed projections. */

import { Value, } from "@sinclair/typebox/value";
import { afterEach, describe, expect, test, } from "bun:test";
import {
  emptyLiveReads,
  fetchHonkboxLiveReads,
  HonkboxLiveMemoryResponse,
  HonkboxLiveQueueResponse,
  HonkboxLiveWarningsResponse,
} from "./honkbox-status-live";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
},);

/** Route stubbed fetch responses by pathname; records authorization. */
function stubFetch(
  routes: Record<string, () => Response>,
): { authorization: () => string | null } {
  let authorization: string | null = null;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit,) => {
    authorization = new Headers(init?.headers,).get("authorization",);
    return routes[new URL(String(url,),).pathname]?.() ?? new Response("nope", { status: 404, },);
  }) as typeof fetch;

  return { authorization: () => authorization, };
}

describe("fetchHonkboxLiveReads", () => {
  test("projects queue, warnings and memory without paths or credentials", async () => {
    const { authorization, } = stubFetch({
      "/v1/queue": () =>
        Response.json({
          jobs: [{
            id: "job-1",
            kind: "images",
            model: "flux",
            state: "running",
            position: 0,
            ttl_secs: 60,
          },],
          gpu_slots: 1,
          queued: 2,
          queue_wait_secs: 45,
          resources: {
            capacities: { gpu_slots: 1, vram_bytes: null, ram_bytes: 17179869184, cpu_threads: null, },
            committed: { gpu_slots: 1, vram_bytes: 0, ram_bytes: 0, cpu_threads: 4, },
            per_kind: [{
              kind: "images",
              committed: { gpu_slots: 1, vram_bytes: 0, ram_bytes: 0, cpu_threads: 0, },
              queue_depth: 2,
              running: 1,
            },],
          },
        },),
      "/v1/status/warnings": () =>
        Response.json({
          schema_version: 1,
          warnings: [{
            code: "config",
            source: "config",
            message: "ignored /home/operator/secret/honkbox.toml for missing key",
          },],
        },),
      "/v1/memory": () =>
        Response.json({
          resident: [{ slug: "flux", path: "/models/flux.safetensors", },],
          capacity: { llm_max_loaded: 2, llm_ttl_secs: 300, },
          gpu: { slot_busy: true, },
          bytes_reserved: 123,
          prefix_layouts: [{ key: "k", },],
          budget: {
            vram_budget_bytes: 8192,
            vram_committed_bytes: 1024,
            vram_headroom_bytes: 7168,
            oom_near_misses: 1,
          },
        },),
    },);

    const reads = await fetchHonkboxLiveReads(
      { baseUrl: "http://127.0.0.1:9010/v1", apiKey: "test-key", },
    );

    expect(authorization(),).toBe("Bearer test-key",);
    expect(reads.queue.live,).toBe(true,);
    expect(reads.queue.queued,).toBe(2,);
    expect(reads.queue.jobs,).toEqual([{
      id: "job-1",
      kind: "images",
      model: "flux",
      state: "running",
      position: 0,
      ttlSecs: 60,
    },],);

    expect(reads.queue.capacities,).toEqual({
      gpuSlots: 1,
      vramBytes: null,
      ramBytes: 17179869184,
      cpuThreads: null,
    },);

    expect(reads.queue.perKind[0]?.kind,).toBe("images",);

    expect(reads.warnings.warnings,).toEqual([{
      code: "config",
      source: "config",
      message: "ignored honkbox.toml for missing key",
    },],);

    expect(reads.memory.live,).toBe(true,);
    expect(reads.memory.residentSlugs,).toEqual(["flux",],);
    expect(reads.memory.gpuSlotBusy,).toBe(true,);
    expect(reads.memory.vramHeadroomBytes,).toBe(7168,);
    expect(reads.memory.prefixCount,).toBe(1,);

    expect(Value.Check(HonkboxLiveQueueResponse, reads.queue,),).toBe(true,);
    expect(Value.Check(HonkboxLiveWarningsResponse, reads.warnings,),).toBe(true,);
    expect(Value.Check(HonkboxLiveMemoryResponse, reads.memory,),).toBe(true,);
  });

  test("each section fails closed with a reason when honkbox is unreachable", async () => {
    globalThis.fetch = (async () => {
      throw new Error("connection refused to http://127.0.0.1:9010 with Bearer test-key",);
    }) as unknown as typeof fetch;

    const reads = await fetchHonkboxLiveReads({ baseUrl: "http://127.0.0.1:9010", },);

    expect(reads.queue.live,).toBe(false,);
    expect(reads.queue.reason,).toBe("unreachable",);
    expect(reads.warnings.reason,).toBe("unreachable",);
    expect(reads.memory.reason,).toBe("unreachable",);
    expect(JSON.stringify(reads,),).not.toContain("test-key",);
  });

  test("a 401 maps to auth-rejected without upstream text", async () => {
    stubFetch({
      "/v1/queue": () => new Response("bad key test-key", { status: 401, },),
      "/v1/status/warnings": () => new Response("no", { status: 401, },),
      "/v1/memory": () => new Response("no", { status: 401, },),
    },);

    const reads = await fetchHonkboxLiveReads(
      { baseUrl: "http://127.0.0.1:9010/v1", apiKey: "test-key", },
    );

    expect(reads.queue.reason,).toBe("auth-rejected",);
    expect(JSON.stringify(reads,),).not.toContain("test-key",);
  });

  test("emptyLiveReads validates against all three schemas", () => {
    const empty = emptyLiveReads();
    expect(Value.Check(HonkboxLiveQueueResponse, empty.queue,),).toBe(true,);
    expect(Value.Check(HonkboxLiveWarningsResponse, empty.warnings,),).toBe(true,);
    expect(Value.Check(HonkboxLiveMemoryResponse, empty.memory,),).toBe(true,);
  });
});
