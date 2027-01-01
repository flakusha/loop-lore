// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Isolation tests for the per-instance backend coordinator. No network, no
 * globals: every test builds its own coordinator and local specs.
 */
import { describe, expect, test, } from "bun:test";
import {
  type BackendInstanceSpec,
  createMultiBackendCoordinator,
} from "./multi-backend-instances";

/** All four families alive at once, as the operator requires. */
function simultaneousSpecs(): BackendInstanceSpec[] {
  return [
    {
      id: "honkbox:9010",
      kind: "honkbox",
      baseUrl: "http://127.0.0.1:9010/",
      modelIds: ["remote-a",],
      owner: "honkbox",
    },
    { id: "swap:8080", kind: "llama-swap", baseUrl: "http://127.0.0.1:8080", modelIds: ["llm-a",], },
    { id: "cpp:9011", kind: "llama.cpp", baseUrl: "http://127.0.0.1:9011", modelIds: ["cpp-a",], },
    { id: "cpp:9012", kind: "llama.cpp", baseUrl: "http://127.0.0.1:9012", modelIds: ["cpp-b",], },
  ];
}

describe("createMultiBackendCoordinator", () => {
  test("registers honkbox, llama-swap and two llama.cpp instances simultaneously", () => {
    const coordinator = createMultiBackendCoordinator();
    for (const spec of simultaneousSpecs()) {
      expect(coordinator.register(spec,).ok,).toBe(true,);
    }

    const snapshot = coordinator.snapshot();
    expect(snapshot.map((record,) => record.kind),).toEqual([
      "honkbox",
      "llama-swap",
      "llama.cpp",
      "llama.cpp",
    ],);

    expect(snapshot[0]?.baseUrl,).toBe("http://127.0.0.1:9010",);
    expect(snapshot[0]?.owner,).toBe("honkbox",);
    expect(coordinator.register(simultaneousSpecs()[0] as BackendInstanceSpec,),).toMatchObject({
      ok: false,
    },);
  });

  test("admits each loop-lore instance to its own slot; conflicts are named", () => {
    const coordinator = createMultiBackendCoordinator();
    for (const spec of simultaneousSpecs()) {
      coordinator.register(spec,);
    }

    const admitted = ["swap:8080", "cpp:9011", "cpp:9012",].map((id,) => coordinator.admit(id,));
    expect(admitted.every((decision,) => decision.kind === "admitted"),).toBe(true,);
    const slots = admitted.map((decision,) => decision.kind === "admitted" ? decision.gpuSlot : -1);
    expect(new Set(slots,).size,).toBe(3,);
    expect(coordinator.releasable(),).toHaveLength(3,);
    expect(coordinator.releasable().some((record,) => record.kind === "honkbox"),).toBe(false,);

    expect(coordinator.admit("swap:8080",),).toEqual({
      kind: "deferred",
      instanceId: "swap:8080",
      reason: "already_admitted",
    },);

    expect(coordinator.admit("swap:8080", "honkbox",),).toEqual({
      kind: "owner_conflict",
      instanceId: "swap:8080",
      expected: "loop-lore",
      observed: "honkbox",
    },);

    expect(coordinator.admit("honkbox:9010",),).toEqual({
      kind: "owner_conflict",
      instanceId: "honkbox:9010",
      expected: "honkbox",
      observed: "loop-lore",
    },);

    expect(coordinator.admit("honkbox:9010", "honkbox",),).toEqual({
      kind: "deferred",
      instanceId: "honkbox:9010",
      reason: "honkbox_managed",
    },);

    expect(coordinator.admit("missing",),).toEqual({
      kind: "deferred",
      instanceId: "missing",
      reason: "unregistered",
    },);
  });

  test("release is per-instance; honkbox and sibling slots are never released", () => {
    const coordinator = createMultiBackendCoordinator();
    for (const spec of simultaneousSpecs()) {
      coordinator.register(spec,);
    }

    for (const id of ["swap:8080", "cpp:9011", "cpp:9012",]) {
      coordinator.admit(id,);
    }

    expect(coordinator.release("cpp:9011",),).toEqual({
      kind: "released",
      instanceId: "cpp:9011",
      modelIds: ["cpp-a",],
    },);

    const statuses = new Map(coordinator.snapshot().map((record,) => [record.id, record.status,]),);
    expect(statuses.get("cpp:9011",),).toBe("released",);
    expect(statuses.get("swap:8080",),).toBe("admitted",);
    expect(statuses.get("cpp:9012",),).toBe("admitted",);
    expect(statuses.get("honkbox:9010",),).toBe("registered",);
    expect(coordinator.releasable().map((record,) => record.id),).toEqual([
      "swap:8080",
      "cpp:9012",
    ],);

    expect(coordinator.release("honkbox:9010",),).toEqual({
      kind: "deferred",
      instanceId: "honkbox:9010",
      reason: "honkbox_managed",
    },);

    expect(coordinator.release("cpp:9011",),).toEqual({
      kind: "deferred",
      instanceId: "cpp:9011",
      reason: "not_admitted",
    },);
  });

  test("a declared slot stays owned by its instance; re-admit reuses it", () => {
    const coordinator = createMultiBackendCoordinator();
    coordinator.register({
      id: "cpp:a",
      kind: "llama.cpp",
      baseUrl: "http://127.0.0.1:9011",
      modelIds: [],
      gpuSlot: 2,
    },);

    coordinator.register({
      id: "cpp:b",
      kind: "llama.cpp",
      baseUrl: "http://127.0.0.1:9012",
      modelIds: [],
      gpuSlot: 2,
    },);

    expect(coordinator.admit("cpp:a",),).toEqual({
      kind: "admitted",
      instanceId: "cpp:a",
      gpuSlot: 2,
    },);

    expect(coordinator.admit("cpp:b",),).toEqual({
      kind: "deferred",
      instanceId: "cpp:b",
      reason: "slot_claimed",
    },);

    coordinator.release("cpp:a",);
    expect(coordinator.admit("cpp:b",),).toEqual({
      kind: "admitted",
      instanceId: "cpp:b",
      gpuSlot: 2,
    },);
  });

  test("two coordinators stay isolated", () => {
    const first = createMultiBackendCoordinator();
    const second = createMultiBackendCoordinator();
    first.register(simultaneousSpecs()[1] as BackendInstanceSpec,);
    first.admit("swap:8080",);

    expect(second.snapshot(),).toEqual([],);
    expect(second.admit("swap:8080",),).toEqual({
      kind: "deferred",
      instanceId: "swap:8080",
      reason: "unregistered",
    },);
  });
});
