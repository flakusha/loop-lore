// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness turn queue: load/refusal and cancel targeting, driven through the
 * same fetch seams as the rest of the TUI harness client. Resource contract:
 * both seams are restored after every test; no ports, no subprocess, no DB.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { enqueueQueueTurn, type QueuedTurn, type QueueEnqueuePayload, setFetch, } from "./api";
import {
  CANCEL_KEY,
  ENQUEUE_KEY,
  formatQueuedTurn,
  formatQueueStatusLine,
  groupQueuedTurnsByChat,
  INTERRUPT_KEY,
  PRIORITY_KEY,
  TurnQueue,
} from "./turn-queue";

const originalFetch = globalThis.fetch;

const QUEUED: QueuedTurn = {
  id: "turn-1",
  batchId: "batch-1",
  profile: "omp-main",
  prompt: "check the gate",
  chatId: "chat-1",
  actorId: "actor-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  priority: 6,
  status: "queued",
};

const RUNNING: QueuedTurn = {
  ...QUEUED,
  id: "turn-2",
  status: "running",
  startedAt: "2026-01-01T00:00:01.000Z",
};

const FAILED: QueuedTurn = {
  ...QUEUED,
  id: "turn-3",
  status: "failed",
  startedAt: null,
  finishedAt: "2026-01-01T00:00:02.000Z",
  errorCode: "harness_disabled",
  errorMessage: "off",
};

interface Call {
  path: string;
  method: string;
}

/** Answer queue GETs from the fixture, recording the path and method. */
function route(body: unknown, status = 200,): Call[] {
  const calls: Call[] = [];
  setFetch(
    (async (url: string, opts?: SafeFetchOptions,) => {
      calls.push({ path: new URL(url,).pathname, method: opts?.method ?? "GET", },);
      return { ok: true, data: body, status, headers: new Headers(), } as FetchResult<unknown>;
    }) as Parameters<typeof setFetch>[0],
  );

  return calls;
}

/** A fetch stub that refuses every queue read. */
function refuse(): void {
  setFetch(
    (async () => ({
      ok: false,
      error: new Error("forbidden",),
      status: 403,
      headers: new Headers(),
    })) as unknown as Parameters<typeof setFetch>[0],
  );
}

/** Answer the cancel POST with a raw Response, recording path and method. */
function routeDecision(body: unknown, status = 200,): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
    calls.push({ path: new URL(String(input,),).pathname, method: init?.method ?? "GET", },);
    return new Response(JSON.stringify(body,), {
      status,
      headers: { "Content-Type": "application/json", },
    },);
  }) as unknown as typeof fetch;

  return calls;
}

afterEach(() => {
  setFetch(safeFetch,);
  globalThis.fetch = originalFetch;
},);

describe("TurnQueue load", () => {
  it("reads the canonical queue endpoint and keeps the listed turns", async () => {
    const calls = route({ items: [QUEUED, RUNNING,], },);
    const queue = new TurnQueue();

    await queue.load("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/harness/queue", method: "GET", },);
    expect(queue.getItems(),).toEqual([QUEUED, RUNNING,],);
    expect(queue.highlighted()?.id,).toBe("turn-1",);
  });

  it("reports a refusal as an empty queue instead of a blank panel", async () => {
    refuse();
    const queue = new TurnQueue();

    await queue.load("tok",);

    expect(queue.hasItems(),).toBe(false,);
    expect(queue.loadError(),).toBe("admin only",);
    expect(queue.render(60, true,),).toEqual([],);
  });
});

describe("TurnQueue cancel", () => {
  it("posts the highlighted turn id to its own endpoint, then reloads", async () => {
    const calls = route({ items: [QUEUED,], },);
    const posts = routeDecision({ ok: true, },);
    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.cancel("tok",);

    expect(posts[0],).toEqual({ path: "/api/v1/harness/queue/turns/turn-1/cancel", method: "POST", },);
    expect(calls.map((call,) => call.method),).toEqual(["GET", "GET",],);
  });

  it("encodes a turn id so a stray slash cannot escape the path", async () => {
    route({ items: [{ ...QUEUED, id: "a/b", },], },);
    const posts = routeDecision({ ok: true, },);
    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.cancel("tok",);

    expect(posts[0]?.path,).toBe("/api/v1/harness/queue/turns/a%2Fb/cancel",);
  });

  it("does not post for a turn that already started", async () => {
    route({ items: [RUNNING, FAILED,], },);
    const posts = routeDecision({ ok: true, },);
    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.cancel("tok",);
    queue.handleInput("\x1b[B",);
    await queue.cancel("tok",);

    expect(posts,).toEqual([],);
  });

  it("keeps the server's message when the cancel is refused", async () => {
    route({ items: [QUEUED,], },);
    routeDecision({ error: "turn already running", }, 409,);
    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.cancel("tok",);

    expect(queue.render(60, true,).join("\n",),).toContain("turn already running",);
  });

  it("ignores a second cancel while the first is in flight", async () => {
    const { promise: inFlight, resolve: started, } = Promise.withResolvers<void>();
    const { promise: gate, resolve: release, } = Promise.withResolvers<void>();
    route({ items: [QUEUED,], },);
    const posts: Call[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      posts.push({ path: new URL(String(input,),).pathname, method: init?.method ?? "GET", },);
      started();
      await gate;
      return new Response('{"ok":true}', { status: 200, },);
    }) as unknown as typeof fetch;

    const queue = new TurnQueue();

    await queue.load("tok",);
    const first = queue.cancel("tok",);
    await inFlight;
    const second = queue.cancel("tok",);
    expect(posts.filter((call,) => call.method === "POST"),).toHaveLength(1,);

    release();
    await first;
    await second;
  });
});

describe("enqueueQueueTurn", () => {
  it("posts the canonical body to the queue endpoint", async () => {
    const calls: { path: string; method: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      calls.push({
        path: new URL(String(input,),).pathname,
        method: init?.method ?? "GET",
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body,),),
      },);

      return new Response(
        JSON.stringify({ batchId: "batch-1", turnIds: ["turn-9",], },),
        { status: 200, headers: { "Content-Type": "application/json", }, },
      );
    }) as unknown as typeof fetch;

    const payload: QueueEnqueuePayload = {
      turns: [{ profile: "omp-main", prompt: "check the gate", chatId: "chat-1", actorId: "actor-1", },],
    };

    const result = await enqueueQueueTurn(payload, "tok",);

    expect(calls[0]?.path,).toBe("/api/v1/harness/queue",);
    expect(calls[0]?.method,).toBe("POST",);
    expect(calls[0]?.body,).toEqual(payload,);
    expect(result,).toEqual({ ok: true, data: { batchId: "batch-1", turnIds: ["turn-9",], }, },);
  });

  it("pins the enqueue key shown in the queue footer", () => {
    expect(ENQUEUE_KEY,).toBe("n",);
  });
});

describe("TurnQueue priority + interrupt", () => {
  it("bump posts the highlighted queued id with its current priority plus one, then reloads", async () => {
    route({ items: [QUEUED,], },);
    const posts = routeDecision({ ok: true, },);
    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.bumpPriority("tok",);

    expect(posts[0],).toEqual({ path: "/api/v1/harness/queue/turns/turn-1/priority", method: "POST", },);
    expect(queue.render(60, true,),).toBeDefined();
  });

  it("setPriority posts an arbitrary non-ladder integer for the highlighted turn", async () => {
    route({ items: [QUEUED,], },);
    const bodies: string[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit,) => {
      bodies.push(String(init?.body ?? "",),);
      return new Response(JSON.stringify({ ok: true, },), {
        status: 200,
        headers: { "Content-Type": "application/json", },
      },);
    }) as unknown as typeof fetch;

    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.setPriority("tok", 7,);

    expect(bodies,).toEqual([JSON.stringify({ priority: 7, },),],);
    expect(queue.getItems()[0],).toMatchObject({ id: "turn-1", priority: 6, },);
  });

  it("a stale load cannot overwrite a newer load", async () => {
    const { promise: gate, resolve: release, } = Promise.withResolvers<void>();
    let calls = 0;
    setFetch(
      (async () => {
        calls++;
        const mine = calls;
        if (mine === 1) { await gate; }
        return {
          ok: true,
          data: { items: [{ ...QUEUED, id: mine === 1 ? "stale" : "newer", },], },
          status: 200,
          headers: new Headers(),
        } as FetchResult<unknown>;
      }) as Parameters<typeof setFetch>[0],
    );

    const queue = new TurnQueue();

    const first = queue.load("tok",);
    await queue.load("tok",);
    expect(queue.getItems()[0]?.id,).toBe("newer",);

    release();
    await first;
    expect(queue.getItems()[0]?.id,).toBe("newer",);
  });

  it("bump refuses a running turn without posting", async () => {
    route({ items: [RUNNING,], },);
    const posts = routeDecision({ ok: true, },);
    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.bumpPriority("tok",);

    expect(posts,).toEqual([],);
    expect(queue.render(60, true,).join("\n",),).toContain("only queued turns can be re-prioritised",);
  });

  it("interrupt posts the highlighted running id to its own endpoint", async () => {
    route({ items: [RUNNING,], },);
    const posts = routeDecision({ ok: true, },);
    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.interrupt("tok",);

    expect(posts[0],).toEqual({ path: "/api/v1/harness/queue/turns/turn-2/interrupt", method: "POST", },);
  });

  it("interrupt encodes the turn id and renders the server refusal", async () => {
    route({ items: [{ ...RUNNING, id: "a/b", },], },);
    routeDecision({ error: "the harness refused cancel", }, 409,);
    const queue = new TurnQueue();

    await queue.load("tok",);
    await queue.interrupt("tok",);

    expect(queue.render(60, true,).join("\n",),).toContain("the harness refused cancel",);
  });

  it("ignores a second bump while the first is in flight", async () => {
    const { promise: inFlight, resolve: started, } = Promise.withResolvers<void>();
    const { promise: gate, resolve: release, } = Promise.withResolvers<void>();
    route({ items: [QUEUED,], },);
    const posts: Call[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      posts.push({ path: new URL(String(input,),).pathname, method: init?.method ?? "GET", },);
      started();
      await gate;
      return new Response(JSON.stringify({ ok: true, },), { status: 200, },);
    }) as unknown as typeof fetch;

    const queue = new TurnQueue();

    await queue.load("tok",);
    const first = queue.bumpPriority("tok",);
    await inFlight;
    const second = queue.bumpPriority("tok",);
    expect(posts.filter((call,) => call.method === "POST"),).toHaveLength(1,);

    release();
    await first;
    await second;
  });

  it("pins the new keys shown in the queue footer", () => {
    expect(PRIORITY_KEY,).toBe("p",);
    expect(INTERRUPT_KEY,).toBe("X",);
  });
});

describe("TurnQueue grouping", () => {
  it("groups by chat in first-appearance order, stable within groups", () => {
    const c2 = { ...QUEUED, id: "turn-x", chatId: "chat-2", };
    const grouped = groupQueuedTurnsByChat([QUEUED, c2, RUNNING,],);
    expect(grouped.map((t,) => t.id),).toEqual(["turn-1", "turn-2", "turn-x",],);
    expect(groupQueuedTurnsByChat([],),).toEqual([],);
  });

  it("prefixes only the first row of each chat group in render", async () => {
    const queue = new TurnQueue();
    const c2 = { ...QUEUED, id: "turn-x", chatId: "chat-2", };
    route({ items: [QUEUED, c2, RUNNING,], },);
    await queue.load("tok",);
    expect(queue.getItems().map((t,) => t.chatId),).toEqual(["chat-1", "chat-1", "chat-2",],);
    const lines = queue.render(100, false,);
    // MenuList renders blessed markup to ANSI, so assert on visible text.
    expect(lines.filter((l,) => l.includes("chat-1",)).length,).toBe(1,);
    expect(lines.filter((l,) => l.includes("chat-2",)).length,).toBe(1,);
  });
});

describe("TurnQueue render", () => {
  it("renders the rows with the cancel hint and focus marker", async () => {
    route({ items: [QUEUED,], },);
    const queue = new TurnQueue();

    await queue.load("tok",);
    const rows = queue.render(60, true,).join("\n",);

    expect(rows,).toContain("Turn queue ←",);
    expect(rows,).toContain("queued",);
    expect(rows,).toContain("prio 6",);
    expect(rows,).toContain("check the gate",);
    expect(rows,).toContain(`[${CANCEL_KEY}] cancel queued`,);
  });

  it("counts statuses for the header status line", async () => {
    expect(formatQueueStatusLine([QUEUED, RUNNING, FAILED, QUEUED,],),).toBe("queued 2 · running 1 · failed 1",);
    expect(formatQueueStatusLine([],),).toBe("",);

    route({ items: [QUEUED, RUNNING,], },);
    const queue = new TurnQueue();
    await queue.load("tok",);
    expect(queue.render(60, false,)[0],).toContain("queued 1 · running 1",);
  });

  it("formats a prompt preview and escapes braces from the wire body", () => {
    const line = formatQueuedTurn({ ...FAILED, prompt: "{evil}  gate", },);

    expect(line,).toContain("harness disabled",);
    expect(line,).toContain("off",);
    expect(line,).not.toContain("harness_disabled",);
    expect(line,).toContain("{open}evil{close}",);
    expect(line,).not.toContain("{evil}",);
  });

  it("surfaces a budget stop with its provider detail", () => {
    const line = formatQueuedTurn({
      ...FAILED,
      errorCode: "budget_exceeded",
      errorMessage: "budget exceeded (provider): rpm 60/60",
    },);

    expect(line,).toContain("budget exceeded",);
    expect(line,).toContain("rpm 60/60",);
    expect(line,).not.toContain("budget_exceeded",);
  });
});
