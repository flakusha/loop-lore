// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Federation panel component tests.
 *
 * The slice imports `apiFetch` from ./htmx, so the transport is stubbed with
 * `mock.module` (the convention for direct importers) rather than by
 * overwriting the global.
 *
 * Behaviours pinned here:
 * - the 403 path renders an error state, not a blank tab;
 * - a payload failing schema validation degrades to the empty default instead
 *   of throwing inside the tab;
 * - the typed-confirm gate rejects empty/mismatched origins, and a mismatched
 *   confirm never reaches the wire;
 * - the plaintext shared token is sent once and does not linger in state;
 * - a blank budget field becomes null (unlimited), never 0.
 */
import { beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { adminFederation, FEDERATION_POLL_MS, } from "./admin-federation";
import { isHttpOrigin, } from "./admin-federation-instance";

import type { ApiFetchMock, } from "../tests/test-types";

let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

/** Shape feFetch throws on a non-2xx response. */
function httpError(status: number,): Error {
  return Object.assign(new Error(`HTTP ${status}`,), { status, },);
}

// ISOLATED-only: mock.module is process-global and poisons later files'
// `./htmx` imports without --isolate (cross-file contamination).
if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: ((url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      return handler(url, opts,);
    }) satisfies ApiFetchMock,
  }),);
}

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
},);

/** Fresh component instance per test — the slice is a plain object literal. */
function fresh() {
  return { ...adminFederation, _fedPollTimer: null, };
}

/** A well-formed usage payload; the schema must accept it. */
const GOOD_USAGE = {
  enabled: true,
  peers: [{
    origin: "https://gpu.example",
    displayName: "GPU",
    state: "trusted",
    linkKind: "remote",
    instanceKind: "general",
    authMode: "tls",
    workloadTrust: true,
    stickyEnabled: false,
    allowedWorkloadClasses: ["chat",],
    advertisedWorkloadClasses: ["chat",],
    hasSharedToken: false,
    capacityBytes: null,
    classes: [{
      workloadClass: "chat",
      inFlight: 1,
      maxConcurrency: 4,
      headroom: 3,
      ewmaLatencyMs: null,
      circuitOpen: false,
      budget: null,
      quota: null,
    },],
  },],
  storage: { assetBytes: 10, heldBytes: 0, totalBytes: 10, assetCount: 2, budgetsAvailable: false, },
};

describeOrSkip("admin federation — load", () => {
  test("loads the usage endpoint and projects peers", async () => {
    handler = async () => Response.json(GOOD_USAGE,);
    const state = fresh();
    // Before the first load, EMPTY_USAGE.enabled is false but fedUsageLoaded
    // gates the badge/OFF empty state so the panel never flashes a false "off".
    expect(state.fedUsageLoaded,).toBe(false,);
    expect(state.fedUsage.enabled,).toBe(false,);
    await state.loadFederation();
    state.destroyFederation();

    expect(calls[0]?.url,).toBe("/api/v1/admin/federation/usage",);
    expect(state.fedUsageLoaded,).toBe(true,);
    expect(state.fedUsage.enabled,).toBe(true,);
    expect(state.fedPeers[0]?.origin,).toBe("https://gpu.example",);
    expect(state.fedError,).toBe("",);
  });

  test("a 403 renders an error state rather than a blank panel", async () => {
    handler = async () => {
      throw httpError(403,);
    };

    const state = fresh();
    await state.loadFederation();
    state.destroyFederation();

    expect(state.fedForbidden,).toBe(true,);
    expect(state.fedUsageLoaded,).toBe(false,);
    expect(state.fedError,).toBe("forbidden",);
  });

  test("a payload failing schema validation degrades to the empty default", async () => {
    // `enabled` is missing, so the schema check fails.
    handler = async () => Response.json({ nonsense: true, },);
    const state = fresh();
    await state.loadFederation();
    state.destroyFederation();

    expect(state.fedUsage.peers,).toEqual([],);
    // A handled parse failure still settles the load: the OFF state is real now.
    expect(state.fedUsageLoaded,).toBe(true,);
    expect(state.fedError,).toBe("",);
  });

  test("a network failure records an error instead of throwing", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const state = fresh();
    await state.loadFederation();
    state.destroyFederation();

    expect(state.fedError,).toBe("usage_network",);
    // No response parsed, so the OFF badge/empty state stay gated.
    expect(state.fedUsageLoaded,).toBe(false,);
  });

  test("polling starts on load and destroyFederation stops it", async () => {
    handler = async () => Response.json(GOOD_USAGE,);
    const state = fresh();
    await state.loadFederation();

    expect(state._fedPollTimer,).not.toBeNull();
    expect(FEDERATION_POLL_MS,).toBe(30_000,);
    const before = calls.length;
    state.destroyFederation();
    expect(state._fedPollTimer,).toBeNull();
    expect(calls.length,).toBe(before,);
  });
},);

describeOrSkip("admin federation — delete typed-confirm", () => {
  test("an empty confirm cannot submit", () => {
    const state = fresh();
    state.fedDeleteOrigin = "https://gpu.example";
    state.fedDeleteConfirm = "";
    expect(state.fedDeleteConfirmed("https://gpu.example",),).toBe(false,);
  });

  test("a mismatched origin cannot submit", () => {
    const state = fresh();
    state.fedDeleteOrigin = "https://gpu.example";
    state.fedDeleteConfirm = "https://cpu.example";
    expect(state.fedDeleteConfirmed("https://gpu.example",),).toBe(false,);
  });

  test("an exact match submits", () => {
    const state = fresh();
    state.fedDeleteOrigin = "https://gpu.example";
    state.fedDeleteConfirm = "https://gpu.example";
    expect(state.fedDeleteConfirmed("https://gpu.example",),).toBe(true,);
  });

  test("a mismatched confirm never reaches the wire", async () => {
    const state = fresh();
    state.fedDeleteOrigin = "https://gpu.example";
    state.fedDeleteConfirm = "https://cpu.example";
    await state.deleteFederationPeer("https://gpu.example",);
    expect(calls,).toHaveLength(0,);
  });

  test("a confirmed delete calls DELETE and clears the confirm fields", async () => {
    handler = async () => Response.json(GOOD_USAGE,);
    const state = fresh();
    state.fedDeleteOrigin = "https://gpu.example";
    state.fedDeleteConfirm = "https://gpu.example";
    await state.deleteFederationPeer("https://gpu.example",);
    state.destroyFederation();

    const del = calls.find((c,) => c.opts.method === "DELETE");
    expect(del?.url,).toBe("/api/v1/admin/federation/peers/https%3A%2F%2Fgpu.example",);
    expect(state.fedDeleteConfirm,).toBe("",);
  });
},);

describeOrSkip("admin federation — peer save", () => {
  test("dispatches the right payload and clears the token afterwards", async () => {
    handler = async (url,) =>
      url.endsWith("/usage",)
        ? Response.json(GOOD_USAGE,)
        : Response.json({
          peer: GOOD_USAGE.peers[0],
          probe: { outcome: "reachable", reason: "", },
        },);

    const state = fresh();
    state.fedPeerDraft.origin = "https://gpu.example";
    state.fedPeerDraft.sharedToken = "secret-token";
    await state.saveFederationPeer();
    state.destroyFederation();

    const post = calls.find((c,) => c.opts.method === "POST");
    const body = JSON.parse(String(post?.opts.body,),);
    expect(body.origin,).toBe("https://gpu.example",);
    expect(body.sharedToken,).toBe("secret-token",);
    // One-way: the plaintext token does not linger in component state.
    expect(state.fedPeerDraft.sharedToken,).toBe("",);
    expect(state.fedProbeOutcome,).toBe("reachable",);
  });

  test("the probe verdict is surfaced from the save response", async () => {
    handler = async (url,) =>
      url.endsWith("/usage",)
        ? Response.json(GOOD_USAGE,)
        : Response.json({
          peer: GOOD_USAGE.peers[0],
          probe: { outcome: "unreachable", reason: "connection refused", },
        },);

    const state = fresh();
    state.fedPeerDraft.origin = "https://gpu.example";
    await state.saveFederationPeer();
    state.destroyFederation();

    expect(state.fedProbeOutcome,).toBe("unreachable",);
    expect(state.fedProbeReason,).toBe("connection refused",);
  });

  test("a refused save still clears the token from component state", async () => {
    handler = async (url,) => {
      if (url.endsWith("/usage",)) { return Response.json(GOOD_USAGE,); }
      throw httpError(422,);
    };

    const state = fresh();
    state.fedPeerDraft.origin = "http://gpu.example";
    state.fedPeerDraft.sharedToken = "secret-token";
    await state.saveFederationPeer();
    state.destroyFederation();

    expect(state.fedError,).toBe("peer_422",);
    expect(state.fedPeerDraft.sharedToken,).toBe("",);
    expect(state.fedProbeOutcome,).toBe("",);
  });
},);

describeOrSkip("admin federation — budget save", () => {
  test("a blank limit is sent as null (unlimited), never 0", async () => {
    handler = async (url,) => url.endsWith("/usage",) ? Response.json(GOOD_USAGE,) : Response.json({},);
    const state = fresh();
    state.fedBudgetDraft.origin = "https://gpu.example";
    state.fedBudgetDraft.workloadClass = "chat";
    state.fedBudgetDraft.maxConcurrency = "";
    state.fedBudgetDraft.requestsPerMinute = "60";
    await state.saveFederationBudget();
    state.destroyFederation();

    const put = calls.find((c,) => c.opts.method === "PUT");
    const body = JSON.parse(String(put?.opts.body,),);
    expect(body.maxConcurrency,).toBeNull();
    expect(body.requestsPerMinute,).toBe(60,);
    expect(body.tokensPerMinute,).toBeNull();
    expect(body.maxQueueDepth,).toBeNull();
  });
},);

describeOrSkip("admin federation — instance identity and origin actions", () => {
  const INSTANCE = {
    instanceId: "127.0.0.1:3000",
    origin: "http://127.0.0.1:3000",
    nodeRole: "instance" as const,
    software: { name: "Loop Lore", version: "0.1.0", },
    state: "ok" as const,
  };

  test("projects the instance identity from the usage payload", async () => {
    handler = async () => Response.json({ ...GOOD_USAGE, instance: INSTANCE, },);
    const state = fresh();
    await state.loadFederation();
    state.destroyFederation();

    expect(state.fedInstance,).toEqual(INSTANCE,);
  });

  test("a malformed instance block degrades to null without blanking the usage", async () => {
    handler = async () => Response.json({ ...GOOD_USAGE, instance: { origin: 42, }, },);
    const state = fresh();
    await state.loadFederation();
    state.destroyFederation();

    expect(state.fedInstance,).toBeNull();
    expect(state.fedPeers,).toHaveLength(1,);
    expect(state.fedUsage.storage,).toEqual(GOOD_USAGE.storage,);
  });

  test("opens only http(s) origins, with noopener,noreferrer", () => {
    const opened: unknown[][] = [];
    const realWindow = (globalThis as any).window;
    (globalThis as any).window = { open: (...args: unknown[]) => opened.push(args,), };
    try {
      const state = fresh();
      state.openFederationOrigin("https://gpu.example",);
      state.openFederationOrigin(" http://cpu.example ",);
      state.openFederationOrigin("javascript:alert(1)",);
      state.openFederationOrigin("not a url",);

      expect(opened,).toEqual([
        ["https://gpu.example/", "_blank", "noopener,noreferrer",],
        ["http://cpu.example/", "_blank", "noopener,noreferrer",],
      ],);
    } finally {
      (globalThis as any).window = realWindow;
    }
  });

  test("copies via the clipboard API", async () => {
    const copied: string[] = [];
    const realNavigator = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (text: string,) => {
            copied.push(text,);
          },
        },
      },
    },);

    try {
      const state = fresh();
      await state.copyFederationOrigin("https://gpu.example",);

      expect(copied,).toEqual(["https://gpu.example",],);
      expect(state.fedCopiedOrigin,).toBe("https://gpu.example",);
    } finally {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: realNavigator, },);
    }
  });

  test("falls back to a selection copy when the clipboard API is absent", async () => {
    const realNavigator = globalThis.navigator;
    const realDocument = (globalThis as any).document;
    const commands: string[] = [];
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: {}, },);
    (globalThis as any).document = {
      createElement: () => ({ value: "", style: {}, select() {}, }),
      body: { appendChild() {}, removeChild() {}, },
      execCommand: (command: string,) => {
        commands.push(command,);
        return true;
      },
    };

    try {
      const state = fresh();
      await state.copyFederationOrigin("https://gpu.example",);

      expect(commands,).toEqual(["copy",],);
      expect(state.fedCopiedOrigin,).toBe("https://gpu.example",);
    } finally {
      (globalThis as any).document = realDocument;
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: realNavigator, },);
    }
  });
},);

describeOrSkip("admin federation — isHttpOrigin", () => {
  test("accepts only http(s) origins", () => {
    const cases: [string, boolean,][] = [
      ["http://gpu.example", true,],
      ["https://gpu.example:8443/path", true,],
      [" http://cpu.example ", true,],
      ["ftp://gpu.example", false,],
      ["javascript:alert(1)", false,],
      ["data:text/html,hi", false,],
      ["not a url", false,],
      ["", false,],
    ];

    for (const [origin, expected,] of cases) {
      expect(isHttpOrigin(origin,),).toBe(expected,);
    }
  });
},);

describeOrSkip("admin federation — matrix save", () => {
  test("round-trips the preference map", async () => {
    const stored = { matrix: { preferences: { chat: ["https://gpu.example",], }, }, };
    handler = async () => Response.json(stored,);
    const state = fresh();
    state.fedMatrix = { chat: ["https://gpu.example",], };
    await state.saveFederationMatrix();

    expect(state.fedMatrix.chat,).toEqual(["https://gpu.example",],);
    const put = calls.find((c,) => c.opts.method === "PUT");
    expect(JSON.parse(String(put?.opts.body,),).preferences.chat,).toEqual(["https://gpu.example",],);
  });
},);
