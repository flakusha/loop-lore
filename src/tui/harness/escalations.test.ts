// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness escalation pane: load, decision targeting, refusals and row safety.
 * Resource contract: both fetch seams are restored after every test; no ports,
 * no subprocess, no DB.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { type PendingEscalation, setFetch, } from "./api";
import { formatEscalation, PendingEscalations, } from "./escalations";
import { APPROVE_KEY, DENY_KEY, } from "./pending-requests";

const originalFetch = globalThis.fetch;

const FIRST: PendingEscalation = {
  id: "esc-1",
  subjectId: "principal-1",
  kind: "root_change",
  targetPath: "/srv/project/notes.md",
  rationale: "write outside the sandbox",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const SECOND: PendingEscalation = {
  ...FIRST,
  id: "esc-2",
  subjectId: "principal-2",
  targetPath: "/srv/project/other.md",
};

interface Call {
  path: string;
  method: string;
}

/** Answer escalation GETs from the fixture, recording path and method. */
function route(body: unknown,): Call[] {
  const calls: Call[] = [];
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    calls.push({ path: new URL(url,).pathname, method: opts?.method ?? "GET", },);

    return { ok: true, data: body, status: 200, headers: new Headers(), } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return calls;
}

/** A fetch stub that refuses every escalation read. */
function refuse(): void {
  const fetchStub = async () =>
    ({
      ok: false,
      error: new Error("forbidden",),
      status: 403,
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

/** Answer the decision POST with a raw Response, recording path and method. */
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

describe("PendingEscalations", () => {
  it("loads the canonical endpoint and keeps the rows", async () => {
    const calls = route({ items: [FIRST, SECOND,], },);
    const escalations = new PendingEscalations();

    await escalations.load("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/harness/escalations", method: "GET", },);
    expect(escalations.getItems(),).toEqual([FIRST, SECOND,],);
    expect(escalations.highlighted()?.id,).toBe("esc-1",);
  });

  it("reports a refusal as an empty queue with an error message", async () => {
    refuse();
    const escalations = new PendingEscalations();

    await escalations.load("tok",);

    expect(escalations.hasItems(),).toBe(false,);
    expect(escalations.loadError(),).toBe("admin only",);
    expect(escalations.render(60, true,),).toEqual([],);
  });

  it("decides the highlighted row; the other row is never posted", async () => {
    const calls = route({ items: [FIRST, SECOND,], },);
    const posts = routeDecision({ ok: true, },);
    const escalations = new PendingEscalations();

    await escalations.load("tok",);
    escalations.handleInput("\x1b[B",);
    expect(escalations.highlighted()?.id,).toBe("esc-2",);
    await escalations.decide("approve", "tok",);

    expect(posts,).toEqual([{ path: "/api/v1/harness/escalations/esc-2/approve", method: "POST", },],);
    expect(posts.some((call,) => call.path.includes("esc-1",)),).toBe(false,);
    expect(escalations.getItems()[0],).toEqual(FIRST,);
    expect(calls.map((call,) => call.method),).toEqual(["GET", "GET",],);
  });

  it("posts deny to the highlighted id and keeps the server message on refusal", async () => {
    route({ items: [FIRST, SECOND,], },);
    routeDecision({ error: "request already resolved", }, 409,);
    const escalations = new PendingEscalations();

    await escalations.load("tok",);
    escalations.handleInput("\x1b[B",);
    await escalations.decide("deny", "tok",);

    expect(escalations.render(60, true,).join("\n",),).toContain("request already resolved",);
  });

  it("renders the block with both decision keys", async () => {
    route({ items: [FIRST,], },);
    const escalations = new PendingEscalations();

    await escalations.load("tok",);
    const rows = escalations.render(60, true,).join("\n",);

    expect(rows,).toContain("Escalations ←",);
    expect(rows,).toContain("root_change",);
    expect(rows,).toContain("principal-1",);
    expect(rows,).toContain(`[${APPROVE_KEY}] approve`,);
    expect(rows,).toContain(`[${DENY_KEY}] deny`,);
  });

  it("escapes braces from the wire body in a row", () => {
    const line = formatEscalation({ ...FIRST, rationale: "{evil} write", kind: "{tool}", },);

    expect(line,).toContain("{open}tool{close}",);
    expect(line,).toContain("{open}evil{close}",);
    expect(line,).not.toContain("{evil}",);
  });
});
