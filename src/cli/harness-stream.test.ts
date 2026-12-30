// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { setHarnessFetch, } from "./harness-client";
import { harnessStream, } from "./harness-stream";

const BASE = "http://stream.test";
const originalFetch = globalThis.fetch;

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

interface SeenCall {
  url: string;
  method: string;
  headers: Headers;
  signal: AbortSignal | null | undefined;
}

function stubFetch(handler: (url: string,) => Response | Promise<Response>,): SeenCall[] {
  const calls: SeenCall[] = [];
  const stub = Object.assign(
    async (input: FetchInput, init?: FetchInit,): Promise<Response> => {
      const url = String(input,);
      calls.push({
        url,
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers,),
        signal: init?.signal,
      },);

      return handler(url,);
    },
    { preconnect: fetch.preconnect, },
  );

  setHarnessFetch(stub as typeof fetch,);
  return calls;
}

function sseResponse(chunks: string[], onCancel?: () => void,): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller,) {
      for (const chunk of chunks) { controller.enqueue(encoder.encode(chunk,),); }
      if (onCancel === undefined) { controller.close(); }
    },
    cancel() {
      onCancel?.();
    },
  },);

  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream", },
  },);
}

afterEach(() => {
  setHarnessFetch(originalFetch,);
},);

describe("harnessStream", () => {
  it("opens the stream route with bearer auth and an SSE Accept header", async () => {
    const calls = stubFetch(() => sseResponse(['event: jobs\ndata: {"items":[]}\n\n',],));
    const frames: { event: string; data: unknown }[] = [];
    const result = await harnessStream({
      apiBase: BASE,
      token: "tok",
      timeoutMs: 1000,
      onFrame: (event, data,) => frames.push({ event, data, },),
    },);

    expect(result,).toEqual({ ok: true, data: { frames: 1, }, },);
    expect(frames,).toEqual([{ event: "jobs", data: { items: [], }, },],);
    expect(calls[0]?.url,).toBe(`${BASE}/api/v1/harness/stream`,);
    expect(calls[0]?.method,).toBe("GET",);
    expect(calls[0]?.headers.get("authorization",),).toBe("Bearer tok",);
    expect(calls[0]?.headers.get("accept",),).toBe("text/event-stream",);
    expect(calls[0]?.signal instanceof AbortSignal,).toBe(true,);
  });

  it("parses CRLF, chunk-split frames and multi-line data", async () => {
    const calls = stubFetch(() =>
      sseResponse([
        ': comment\r\n\r\nevent: run\r\ndata: {"runId":"r1"}\r\n\r\nevent: jo',
        'bs\r\ndata: {\r\ndata: "items":[]}\r\n\r\n',
        "event: ping\r",
        '\ndata: {"t":1}\r\n\r\n',
      ],)
    );

    const frames: { event: string; data: unknown }[] = [];
    const result = await harnessStream({
      apiBase: BASE,
      token: "tok",
      timeoutMs: 1000,
      onFrame: (event, data,) => frames.push({ event, data, },),
    },);

    expect(result,).toEqual({ ok: true, data: { frames: 3, }, },);
    expect(frames,).toEqual([
      { event: "run", data: { runId: "r1", }, },
      { event: "jobs", data: { items: [], }, },
      { event: "ping", data: { t: 1, }, },
    ],);

    expect(calls,).toHaveLength(1,);
  });

  it("stops at maxFrames and cancels the reader", async () => {
    let cancelled = false;
    stubFetch(() =>
      sseResponse(
        ['event: run\ndata: {"runId":"r1"}\n\nevent: jobs\ndata: {"items":[]}\n\n',],
        () => {
          cancelled = true;
        },
      )
    );

    const frames: string[] = [];
    const result = await harnessStream({
      apiBase: BASE,
      token: "tok",
      maxFrames: 1,
      timeoutMs: 1000,
      onFrame: (event,) => frames.push(event,),
    },);

    expect(result,).toEqual({ ok: true, data: { frames: 1, }, },);
    expect(frames,).toEqual(["run",],);
    expect(cancelled,).toBe(true,);
  });

  it("ends normally on the timeout and aborts the request signal", async () => {
    const calls = stubFetch(() => sseResponse(['event: ping\ndata: {"t":1}\n\n',], () => {},));
    const frames: string[] = [];
    const started = Date.now();
    const result = await harnessStream({
      apiBase: BASE,
      token: "tok",
      timeoutMs: 30,
      onFrame: (event,) => frames.push(event,),
    },);

    expect(result,).toEqual({ ok: true, data: { frames: 1, }, },);
    expect(frames,).toEqual(["ping",],);
    expect(Date.now() - started,).toBeLessThan(2000,);
    expect(calls[0]?.signal?.aborted,).toBe(true,);
  });

  it("surfaces non-2xx responses as the shared error arm", async () => {
    stubFetch(() => Response.json({ error: "forbidden", }, { status: 403, },));
    const forbidden = await harnessStream({ apiBase: BASE, token: "tok", timeoutMs: 1000, },);
    expect(forbidden,).toEqual({ ok: false, error: "forbidden", status: 403, },);

    stubFetch(() => new Response("no service", { status: 503, },));
    const unavailable = await harnessStream({ apiBase: BASE, token: "tok", timeoutMs: 1000, },);
    expect(unavailable,).toEqual({ ok: false, error: "HTTP 503", status: 503, },);
  });

  it("reports invalid frame JSON and transport failures as errors", async () => {
    stubFetch(() => sseResponse(["event: run\ndata: not-json\n\n",],));
    const malformed = await harnessStream({ apiBase: BASE, token: "tok", timeoutMs: 1000, },);
    expect(malformed.ok,).toBe(false,);
    if (!malformed.ok) { expect(malformed.error,).toContain("Invalid SSE frame data",); }

    stubFetch(() => {
      throw new Error("connection refused",);
    },);

    const failed = await harnessStream({ apiBase: BASE, token: "tok", timeoutMs: 1000, },);
    expect(failed,).toEqual({ ok: false, error: "connection refused", },);
  });
});
