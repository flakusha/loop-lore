// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Wrappers for the operator-only harness endpoints: queue, escalations,
 * settings and run files. Resource contract (parallel-safe): each test owns
 * its fetch stub and restores the module-level seam in `afterEach`; no ports,
 * no subprocess, no shared mutable state.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import {
  cancelQueueTurn,
  decideEscalation,
  enqueueTurns,
  interruptQueueTurn,
  loadEscalations,
  loadQueue,
  loadRunFiles,
  loadSettings,
  saveSettings,
  setFetch,
  setQueueTurnPriority,
} from "./api";

const originalFetch = globalThis.fetch;

afterEach(() => {
  setFetch(safeFetch,);
  globalThis.fetch = originalFetch;
},);

interface Call {
  path: string;
  query: string;
  method: string;
  token: string | undefined;
  body: unknown;
}

/** Route every GET through the safeFetch seam, recording the request. */
function getRoute<T,>(data: T,): Call[] {
  const calls: Call[] = [];
  setFetch(
    (async (url: string, opts?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      const parsed = new URL(url,);
      calls.push({
        path: parsed.pathname,
        query: parsed.search,
        method: opts?.method ?? "GET",
        token: (opts?.auth as { sessionToken?: string } | undefined)?.sessionToken,
        body: undefined,
      },);

      return { ok: true, data, status: 200, headers: new Headers(), } as FetchResult<T>;
    }) as Parameters<typeof setFetch>[0],
  );

  return calls;
}

/** Route every write through a raw fetch, which keeps the refusal body. */
function writeRoute(body: unknown, status = 200,): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    const parsed = new URL(String(input,),);
    calls.push({
      path: parsed.pathname,
      query: parsed.search,
      method: init?.method ?? "GET",
      token: (init?.headers as Record<string, string> | undefined)?.["Authorization"],
      body: typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,
    },);

    return new Response(JSON.stringify(body,), {
      status,
      headers: { "Content-Type": "application/json", },
    },);
  }) as unknown as typeof fetch;

  return calls;
}

const TURN = {
  profile: "omp-main",
  prompt: "ship the gate",
  chatId: "chat-1",
  actorId: "actor-1",
};

describe("queue wrappers", () => {
  it("lists turns with an optional limit and the session token", async () => {
    const calls = getRoute({ items: [], },);

    const result = await loadQueue(5, "tok",);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.path,).toBe("/api/v1/harness/queue",);
    expect(calls[0]?.query,).toBe("?limit=5",);
    expect(calls[0]?.token,).toBe("tok",);
  });

  it("posts an enqueue batch with an optional batch id", async () => {
    const calls = writeRoute({ batchId: "b-1", turnIds: ["t-1",], },);

    const result = await enqueueTurns([TURN,], "tok", "b-1",);

    expect(result.ok,).toBe(true,);
    if (result.ok) { expect(result.data.turnIds,).toEqual(["t-1",],); }
    expect(calls[0]?.path,).toBe("/api/v1/harness/queue",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(calls[0]?.token,).toBe("Bearer tok",);
    expect(calls[0]?.body,).toEqual({ turns: [TURN,], batchId: "b-1", },);
  });

  it("cancels a turn with its id encoded into the path", async () => {
    const calls = writeRoute({ ok: true, },);

    const result = await cancelQueueTurn("turn/a", "tok",);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.path,).toBe("/api/v1/harness/queue/turns/turn%2Fa/cancel",);
    expect(calls[0]?.method,).toBe("POST",);
  });

  it("surfaces the server's refusal for a running turn", async () => {
    writeRoute({ error: "turn already running", }, 409,);

    const result = await cancelQueueTurn("t-1", "tok",);

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error,).toBe("turn already running",);
      expect(result.status,).toBe(409,);
    }
  });

  it("posts a priority bump with the id encoded into the path", async () => {
    const calls = writeRoute({ ok: true, },);

    const result = await setQueueTurnPriority("turn/a", 3, "tok",);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.path,).toBe("/api/v1/harness/queue/turns/turn%2Fa/priority",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(calls[0]?.body,).toEqual({ priority: 3, },);
  });

  it("posts an interrupt with the id encoded into the path", async () => {
    const calls = writeRoute({ ok: true, },);

    const result = await interruptQueueTurn("turn/a", "tok",);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.path,).toBe("/api/v1/harness/queue/turns/turn%2Fa/interrupt",);
    expect(calls[0]?.method,).toBe("POST",);
  });
});

describe("escalation wrappers", () => {
  const ESCALATION = {
    id: "esc-1",
    subjectId: "actor-1",
    kind: "root_change",
    targetPath: "/srv/project",
    rationale: "needs a root edit",
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  it("lists pending requests", async () => {
    const calls = getRoute({ items: [ESCALATION,], },);

    const result = await loadEscalations("tok",);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.path,).toBe("/api/v1/harness/escalations",);
    if (result.ok) { expect(result.data.items,).toHaveLength(1,); }
  });

  it("posts approve/deny to the addressed request with an encoded id", async () => {
    const calls = writeRoute({ ok: true, },);

    await decideEscalation("esc/1", "deny", "tok",);

    expect(calls[0]?.path,).toBe("/api/v1/harness/escalations/esc%2F1/deny",);
    expect(calls[0]?.method,).toBe("POST",);
  });

  it("maps an admin refusal to the shared admin-only message", async () => {
    setFetch(
      (async () =>
        ({
          ok: false,
          error: new Error("Forbidden",),
          status: 403,
          headers: new Headers(),
        }) as FetchResult<{ items: [] }>) as Parameters<typeof setFetch>[0],
    );

    const result = await loadEscalations(undefined,);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toBe("admin only",); }
  });
});

describe("settings wrappers", () => {
  const SETTINGS = {
    enabled: false,
    profiles: [{
      name: "p1",
      flavor: "omp",
      transport: "acp" as const,
      usageClasses: ["subscription-backed",],
      subscriptionBacked: true,
      noteKey: "harness.tos.note.omp",
      tosGrayzoneAcknowledged: false,
      availability: { available: true, },
    },],
    repoAccessEnabled: false,
  };

  it("reads the settings view", async () => {
    const calls = getRoute(SETTINGS,);

    const result = await loadSettings("tok",);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.path,).toBe("/api/v1/harness/settings",);
    if (result.ok) { expect(result.data.enabled,).toBe(false,); }
  });

  it("puts only the supplied fields, including the whole ack map", async () => {
    const saved = {
      ...SETTINGS,
      enabled: true,
      profiles: [{ ...SETTINGS.profiles[0]!, tosGrayzoneAcknowledged: true, },],
    };

    const calls = writeRoute(saved,);

    const result = await saveSettings({ enabled: true, acknowledgements: { p1: true, }, }, "tok",);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.method,).toBe("PUT",);
    expect(calls[0]?.body,).toEqual({ enabled: true, acknowledgements: { p1: true, }, },);
    if (result.ok) { expect(result.data.enabled,).toBe(true,); }
  });

  it("surfaces the validation message of a rejected patch", async () => {
    writeRoute({ error: 'harness.acp.tos_acknowledgements: no configured profile named "ghost"', }, 400,);

    const result = await saveSettings({ acknowledgements: { ghost: true, }, }, "tok",);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("no configured profile named",); }
  });
});

describe("run files wrapper", () => {
  it("lists one sandbox level with the path encoded", async () => {
    const files = { root: "tree/main/.harness", path: "src/deep", entries: [], };
    const calls = getRoute(files,);

    const result = await loadRunFiles("run/1", "src/deep", "tok",);

    expect(result.ok,).toBe(true,);
    expect(calls[0]?.path,).toBe("/api/v1/harness/runs/run%2F1/files",);
    expect(calls[0]?.query,).toBe("?path=src%2Fdeep",);
    if (result.ok) { expect(result.data.entries,).toEqual([],); }
  });
});
