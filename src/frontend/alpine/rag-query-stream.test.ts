// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { RagQueryStreamState, } from "./rag-query-stream";
import type { RagChunkHit, } from "./types-rag";
import "./rag-query-stream";

type StreamRequestInit = RequestInit & { stream?: boolean };
type ApiFetchMock = (url: string, opts?: StreamRequestInit,) => Promise<Response>;
const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  ragQueryStream?: () => RagQueryStreamState;
};

const originalApiFetch = g.apiFetch;

let calls: Array<{ url: string; opts?: StreamRequestInit }> = [];
let handler: ApiFetchMock = async () => sseResponse([],);

function fresh(): RagQueryStreamState {
  return g.ragQueryStream!() as RagQueryStreamState;
}

const chunk: RagChunkHit = {
  chunkId: "c1",
  documentId: "d1",
  sourceKind: "manual",
  sourceId: "w1:notes",
  title: "Notes",
  content: "the tide gate opens at dawn",
  score: 0.9,
  chunkIndex: 0,
};

function sseResponse(blocks: string[],): Response {
  const body = new ReadableStream({
    start(controller,) {
      for (const block of blocks) {
        controller.enqueue(new TextEncoder().encode(block,),);
      }

      controller.close();
    },
  },);

  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream", }, },);
}

beforeEach(() => {
  calls = [];
  handler = async () => sseResponse([],);
  g.apiFetch = async (url: string, opts?: StreamRequestInit,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };
},);

afterEach(() => {
  g.apiFetch = originalApiFetch;
},);

describe("ragQueryStream", () => {
  test("run() posts the scoped query and maps the SSE results event", async () => {
    handler = async () =>
      sseResponse([
        `event: results\ndata: ${JSON.stringify({ chunks: [chunk,], },)}\n\n`,
        "event: done\ndata: {}\n\n",
      ],);

    const state = fresh();

    await state.run("  tide gate ", "w1",);

    expect(calls.length,).toBe(1,);
    expect(calls[0]?.url,).toBe("/api/v1/rag/query/stream",);
    expect(calls[0]?.opts?.method,).toBe("POST",);
    expect(calls[0]?.opts?.stream,).toBe(true,);
    expect(JSON.parse(calls[0]?.opts?.body as string,),).toEqual({ query: "tide gate", scope: { worldId: "w1", }, },);
    expect(state.visible,).toBe(true,);
    expect(state.loading,).toBe(false,);
    expect(state.error,).toBe(false,);
    expect(state.searched,).toBe("tide gate",);
    expect(state.chunks,).toEqual([chunk,],);
  });

  test("blank query or scope resets without fetching", async () => {
    const state = fresh();
    await state.run("  ", "w1",);
    await state.run("tide", "  ",);

    expect(calls.length,).toBe(0,);
    expect(state.visible,).toBe(false,);
    expect(state.chunks,).toEqual([],);
  });

  test("a stream without a results event shows the error state", async () => {
    handler = async () => sseResponse(["event: done\ndata: {}\n\n",],);
    const state = fresh();
    state.chunks = [chunk,];
    state.searched = "old";

    await state.run("tide", "w1",);

    expect(state.error,).toBe(true,);
    expect(state.searched,).toBe("",);
    expect(state.chunks,).toEqual([],);
  });

  test("a response without a readable body shows the error state", async () => {
    handler = async () => new Response(null, { status: 200, },);
    const state = fresh();

    await state.run("tide", "w1",);

    expect(state.error,).toBe(true,);
    expect(state.chunks,).toEqual([],);
  });

  test("stale run() response never overwrites a newer one", async () => {
    let resolveFirst!: (res: Response,) => void;
    handler = async () => {
      if (calls.length === 1) {
        return new Promise<Response>((resolve,) => {
          resolveFirst = resolve;
        },);
      }

      return sseResponse([
        `event: results\ndata: ${JSON.stringify({ chunks: [], },)}\n\n`,
        "event: done\ndata: {}\n\n",
      ],);
    };

    const state = fresh();
    const first = state.run("old", "w1",);
    const second = state.run("new", "w1",);
    await second;
    resolveFirst(sseResponse([
      `event: results\ndata: ${JSON.stringify({ chunks: [chunk,], },)}\n\n`,
      "event: done\ndata: {}\n\n",
    ],),);

    await first;

    expect(state.searched,).toBe("new",);
    expect(state.chunks,).toEqual([],);
    expect(state.error,).toBe(false,);
  });

  test("clear() hides the panel and discards an in-flight stream", async () => {
    let resolveFirst!: (res: Response,) => void;
    handler = async () =>
      new Promise<Response>((resolve,) => {
        resolveFirst = resolve;
      },);

    const state = fresh();
    const pending = state.run("tide", "w1",);
    state.clear();
    resolveFirst(sseResponse([
      `event: results\ndata: ${JSON.stringify({ chunks: [chunk,], },)}\n\n`,
      "event: done\ndata: {}\n\n",
    ],),);

    await pending;

    expect(state.visible,).toBe(false,);
    expect(state.loading,).toBe(false,);
    expect(state.error,).toBe(false,);
    expect(state.searched,).toBe("",);
    expect(state.chunks,).toEqual([],);
  });

  test("noResultsLabel interpolates the searched text", () => {
    const state = fresh();
    state.searched = "tide";
    expect(state.noResultsLabel(),).toBe(`No streaming results for "tide"`,);
  });

  test("exposes citation helpers for rendered hits", () => {
    const state = fresh();
    expect(state.citationLabel(chunk, 0,),).toBe("[1] Notes — manual/w1:notes",);
    expect(state.citationSegments(chunk, "tide",).some((seg,) => seg.hit),).toBe(true,);
    state.citationToggle(chunk.chunkId,);
    expect(state.citationExpanded(chunk.chunkId,),).toBe(true,);
  });
});
