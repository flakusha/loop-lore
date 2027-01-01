// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Composition tests: no live processes or network. Fake `ServerInstance`
 * records are local to each test and carry only the fields the builder reads.
 */
import { describe, expect, test, } from "bun:test";
import { createSharedAdmissionBudget, } from "../integrations/harness/shared-admission-budget";
import type { HonkboxAdmissionDecision, } from "../integrations/honkbox/capabilities";
import { createLogger, } from "../logger";
import type { ServerInstance, ServerLaunch, } from "../services/server-external-manager/types";
import { releaseModelsForRender, } from "./llama-swap-release";
import { buildMultiBackendCoordinator, } from "./multi-backend-composition";

createLogger({ level: "error", },);

/**
 * @param type - instance discriminator
 * @param port - bind port
 * @param launch - optional launch config
 * @returns a minimal server instance shaped like the external manager's
 */
function instance(
  type: ServerInstance["type"],
  port: number,
  launch?: ServerLaunch,
): ServerInstance {
  return {
    type,
    port,
    pid: port,
    startedAt: 0,
    process: {} as unknown as ServerInstance["process"],
    launch,
  };
}

/** @returns the standard four-backend fleet used by the composition tests */
function simultaneousInstances(): ServerInstance[] {
  return [
    instance("honkbox", 9010, {
      kind: "honkbox",
      opts: { enabled: true, port: 9010, apiKey: "sk-hb", },
    },),
    instance("llama-swap", 8080, { kind: "llama-swap", opts: { configPath: "/etc/llama-swap.yml", }, },),
    instance("llama-cpp", 9011, {
      kind: "llama-cpp",
      opts: { enabled: true, modelPath: "/models/cpp-a.gguf", port: 9011, alias: "cpp-a", },
    },),
    instance("llama-cpp", 9012, {
      kind: "llama-cpp",
      opts: { enabled: true, modelPath: "/models/cpp-b.gguf", port: 9012, alias: "cpp-b", },
    },),
  ];
}

describe("buildMultiBackendCoordinator", () => {
  test("registers honkbox, llama-swap and two llama.cpp with distinct slots", () => {
    const composed = buildMultiBackendCoordinator(simultaneousInstances(),);

    expect(composed.snapshot().map((record,) => [record.id, record.kind, record.owner, record.status,]),).toEqual([
      ["honkbox:9010", "honkbox", "honkbox", "registered",],
      ["llama-swap:8080", "llama-swap", "loop-lore", "admitted",],
      ["llama.cpp:9011", "llama.cpp", "loop-lore", "admitted",],
      ["llama.cpp:9012", "llama.cpp", "loop-lore", "admitted",],
    ],);

    expect(composed.snapshot()[0]?.heldSlot,).toBeUndefined();
    expect(composed.snapshot()[3]?.modelIds,).toEqual(["cpp-b",],);
    const slots = composed.releasable().map((record,) => record.heldSlot);
    expect(slots,).toHaveLength(3,);
    expect(new Set(slots,).size,).toBe(3,);
    expect(composed.compositionDecisions(),).toEqual([
      { kind: "deferred", instanceId: "honkbox:9010", reason: "honkbox_managed", },
      { kind: "admitted", instanceId: "llama-swap:8080", gpuSlot: 0, },
      { kind: "admitted", instanceId: "llama.cpp:9011", gpuSlot: 1, },
      { kind: "admitted", instanceId: "llama.cpp:9012", gpuSlot: 2, },
    ],);
  });

  test("llama.cpp router instances with absent or blank modelPath carry no model ids", () => {
    const composed = buildMultiBackendCoordinator([
      instance("llama-cpp", 9014, { kind: "llama-cpp", opts: { enabled: true, port: 9014, }, },),
      instance("llama-cpp", 9015, { kind: "llama-cpp", opts: { enabled: true, port: 9015, modelPath: "   ", }, },),
    ],);

    expect(composed.snapshot().map((record,) => record.modelIds),).toEqual([[], [],],);
  });

  test("a shared ceiling defers later backends and is freed on release", () => {
    const budget = createSharedAdmissionBudget(1,);
    const composed = buildMultiBackendCoordinator(simultaneousInstances(), undefined, { budget, },);

    expect(budget.inUse,).toBe(1,);
    expect(composed.compositionDecisions(),).toEqual([
      { kind: "deferred", instanceId: "honkbox:9010", reason: "honkbox_managed", },
      { kind: "admitted", instanceId: "llama-swap:8080", gpuSlot: 0, },
      { kind: "deferred", instanceId: "llama.cpp:9011", reason: "slot_claimed", },
      { kind: "deferred", instanceId: "llama.cpp:9012", reason: "slot_claimed", },
    ],);

    expect(composed.release("llama-swap:8080",),).toEqual({
      kind: "released",
      instanceId: "llama-swap:8080",
      modelIds: [],
    },);

    expect(budget.inUse,).toBe(0,);
  });

  test("honkbox is never admitted or released locally", () => {
    const composed = buildMultiBackendCoordinator(simultaneousInstances(),);

    expect(composed.admit("honkbox:9010",),).toEqual({
      kind: "owner_conflict",
      instanceId: "honkbox:9010",
      expected: "honkbox",
      observed: "loop-lore",
    },);

    expect(composed.release("honkbox:9010",),).toEqual({
      kind: "deferred",
      instanceId: "honkbox:9010",
      reason: "honkbox_managed",
    },);

    expect(composed.releasable().some((record,) => record.kind === "honkbox"),).toBe(false,);
    expect(composed.snapshot()[0]?.status,).toBe("registered",);
  });

  test("a loop-lore honkbox signal is reported, not obeyed", () => {
    const signal: HonkboxAdmissionDecision = {
      owner: "loop-lore",
      localAdmissionDenied: false,
      gpuSlots: 0,
    };

    const composed = buildMultiBackendCoordinator(simultaneousInstances(), signal,);

    expect(composed.compositionDecisions()[0],).toEqual({
      kind: "owner_conflict",
      instanceId: "honkbox:9010",
      expected: "honkbox",
      observed: "loop-lore",
    },);

    expect(composed.snapshot()[0]?.owner,).toBe("honkbox",);
    expect(composed.snapshot()[0]?.status,).toBe("registered",);
    expect(composed.releasable(),).toHaveLength(3,);
  });

  test("a honkbox-owned signal adds no conflict but denies local admission", () => {
    const signal: HonkboxAdmissionDecision = {
      owner: "honkbox",
      localAdmissionDenied: true,
      gpuSlots: 2,
    };

    const composed = buildMultiBackendCoordinator(simultaneousInstances(), signal,);
    const decisions = composed.compositionDecisions();

    expect(decisions.some((decision,) => decision.kind === "owner_conflict"),).toBe(false,);
    // localAdmissionDenied is the authoritative "do not take a local GPU slot" signal.
    expect(decisions.filter((decision,) => decision.kind === "deferred"),).toHaveLength(4,);
    expect(composed.releasable(),).toHaveLength(0,);
  });

  test("inconsistent honkbox signal (owner without local denial) is reported as conflict", () => {
    const signal: HonkboxAdmissionDecision = {
      owner: "honkbox",
      localAdmissionDenied: false,
      gpuSlots: 0,
    };

    const composed = buildMultiBackendCoordinator(simultaneousInstances(), signal,);
    const decisions = composed.compositionDecisions();

    expect(decisions[0],).toEqual({
      kind: "owner_conflict",
      instanceId: "honkbox:9010",
      expected: "honkbox",
      observed: "honkbox",
    },);

    // localAdmissionDenied is false, so local backends may still be admitted.
    expect(composed.releasable(),).toHaveLength(3,);
  });

  test("a honkbox-owned signal adds no conflict and denies local admission", () => {
    const signal: HonkboxAdmissionDecision = {
      owner: "honkbox",
      localAdmissionDenied: true,
      gpuSlots: 2,
    };

    const budget = createSharedAdmissionBudget(1,);

    const composed = buildMultiBackendCoordinator(simultaneousInstances(), signal, { budget, },);

    expect(composed.compositionDecisions().some((decision,) => decision.kind === "owner_conflict"),).toBe(false,);
    // honkbox owns GPU admission: no local candidate may take a slot.
    expect(composed.releasable(),).toHaveLength(0,);
    expect(composed.compositionDecisions(),).toEqual([
      { kind: "deferred", instanceId: "honkbox:9010", reason: "honkbox_managed", },
      { kind: "deferred", instanceId: "llama-swap:8080", reason: "local_admission_denied", },
      { kind: "deferred", instanceId: "llama.cpp:9011", reason: "local_admission_denied", },
      { kind: "deferred", instanceId: "llama.cpp:9012", reason: "local_admission_denied", },
    ],);

    expect(composed.snapshot().map((record,) => record.status),).toEqual([
      "registered",
      "registered",
      "registered",
      "registered",
    ],);

    // A denied candidate holds no shared admission slot.
    expect(budget.inUse,).toBe(0,);
  });

  test("rebuild from the same instances is idempotent", () => {
    const instances = simultaneousInstances();
    const first = buildMultiBackendCoordinator(instances,);
    const second = buildMultiBackendCoordinator(instances,);

    expect(second.snapshot(),).toEqual(first.snapshot(),);
    expect(second.compositionDecisions(),).toEqual(first.compositionDecisions(),);
    expect(second.releasable().map((record,) => record.heldSlot),).toEqual([0, 1, 2,],);
  });

  test("out-of-scope servers are ignored; a missing honkbox is deferred", () => {
    const signal: HonkboxAdmissionDecision = {
      owner: "honkbox",
      localAdmissionDenied: true,
      gpuSlots: 1,
    };

    const composed = buildMultiBackendCoordinator([
      instance("sd-cpp", 9013,),
      instance("comfyui", 8188,),
    ], signal,);

    expect(composed.snapshot(),).toEqual([],);
    expect(composed.compositionDecisions(),).toEqual([
      { kind: "deferred", instanceId: "honkbox", reason: "unregistered", },
    ],);
  });

  test("composed fleet drives a render release that spares honkbox", async () => {
    const composed = buildMultiBackendCoordinator(simultaneousInstances(),);
    const seen: { url: string; method: string }[] = [];
    const unloaded = new Set<string>();
    const warmByPort: Record<string, string[]> = {
      "9010": [],
      "8080": ["llm-a",],
      "9011": ["cpp-a",],
      "9012": ["cpp-b",],
    };

    const summary = await releaseModelsForRender({
      instances: composed,
      drainPollMs: 1,
      drainTimeoutMs: 100,
      fetchImpl: (async (url: unknown, init?: RequestInit,) => {
        const raw = String(url,);
        seen.push({ url: raw, method: init?.method ?? "GET", },);
        const parsed = new URL(raw,);
        if (parsed.pathname === "/running") {
          const warm = warmByPort[parsed.port] ?? [];
          return Response.json({
            running: warm.filter((model,) => !unloaded.has(model,)).map((model,) => ({ model, })),
          },);
        }

        unloaded.add(decodeURIComponent(parsed.pathname.split("/",).pop() ?? "",),);
        return Response.json({ msg: "ok", },);
      }) as typeof fetch,
    },);

    expect(summary,).toEqual({
      released: ["llm-a", "cpp-a", "cpp-b",],
      probeOk: true,
    },);

    expect(seen.some((call,) => new URL(call.url,).port === "9010"),).toBe(false,);
    expect(composed.releasable(),).toEqual([],);
    expect(composed.snapshot().map((record,) => record.status),).toEqual([
      "registered",
      "released",
      "released",
      "released",
    ],);
  });
});
