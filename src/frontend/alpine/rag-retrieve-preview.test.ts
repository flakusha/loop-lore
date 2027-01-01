// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { RagRetrievePreviewState, } from "./rag-retrieve-preview";
import type { RagChunkHit, } from "./types-rag";
import "./rag-retrieve-preview";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  ragRetrievePreview?: () => RagRetrievePreviewState;
};

const originalApiFetch = g.apiFetch;

let urls: string[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

function fresh(): RagRetrievePreviewState {
  return g.ragRetrievePreview!() as RagRetrievePreviewState;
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

/** feFetch rejects non-2xx instead of returning a Response with ok=false. */
function httpError(status: number,): Error {
  return Object.assign(new Error(`HTTP ${status}`,), { status, },);
}

beforeEach(() => {
  urls = [];
  handler = async () => Response.json({},);
  g.apiFetch = async (url: string, opts?: RequestInit,) => {
    urls.push(url,);
    return handler(url, opts,);
  };
},);

afterEach(() => {
  g.apiFetch = originalApiFetch;
},);

describe("ragRetrievePreview", () => {
  test("run() trims the query, encodes scope params, and maps chunks", async () => {
    handler = async () => Response.json({ chunks: [chunk,], },);
    const state = fresh();

    await state.run("  tide gate ", "world/1",);

    expect(urls,).toEqual(["/api/v1/rag/retrieve?q=tide+gate&worldId=world%2F1",],);
    expect(state.visible,).toBe(true,);
    expect(state.loading,).toBe(false,);
    expect(state.error,).toBe(false,);
    expect(state.query,).toBe("tide gate",);
    expect(state.searched,).toBe("tide gate",);
    expect(state.chunks,).toEqual([chunk,],);
  });

  test("blank query or scope resets without fetching", async () => {
    const state = fresh();
    await state.run("  ", "w1",);
    await state.run("tide", "  ",);

    expect(urls,).toEqual([],);
    expect(state.visible,).toBe(false,);
    expect(state.chunks,).toEqual([],);
  });

  test("thrown 404 shows the error state and clears previous hits", async () => {
    handler = async () => {
      throw httpError(404,);
    };

    const state = fresh();
    state.chunks = [chunk,];
    state.searched = "old";
    await state.run("hidden", "w1",);

    expect(state.visible,).toBe(true,);
    expect(state.loading,).toBe(false,);
    expect(state.error,).toBe(true,);
    expect(state.searched,).toBe("",);
    expect(state.chunks,).toEqual([],);
  });

  test("stale run() response never overwrites a newer one", async () => {
    let resolveFirst!: (res: Response,) => void;
    handler = async () => {
      if (urls.length === 1) {
        return new Promise<Response>((resolve,) => {
          resolveFirst = resolve;
        },);
      }

      return Response.json({ chunks: [], },);
    };

    const state = fresh();
    const first = state.run("old", "w1",);
    const second = state.run("new", "w1",);
    await second;
    resolveFirst(Response.json({ chunks: [chunk,], },),);
    await first;

    expect(state.searched,).toBe("new",);
    expect(state.chunks,).toEqual([],);
    expect(state.error,).toBe(false,);
  });

  test("clear() hides the preview and discards an in-flight response", async () => {
    let resolveFirst!: (res: Response,) => void;
    handler = async () =>
      new Promise<Response>((resolve,) => {
        resolveFirst = resolve;
      },);

    const state = fresh();
    const pending = state.run("tide", "w1",);
    state.clear();
    resolveFirst(Response.json({ chunks: [chunk,], },),);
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
    expect(state.noResultsLabel(),).toBe('No retrieval results for "tide"',);
  });

  test("exposes citation helpers for rendered hits", () => {
    const state = fresh();
    expect(state.citationLabel(chunk, 0,),).toBe("[1] Notes — manual/w1:notes",);
    expect(state.citationSegments(chunk, "tide",).some((seg,) => seg.hit),).toBe(true,);
    state.citationToggle(chunk.chunkId,);
    expect(state.citationExpanded(chunk.chunkId,),).toBe(true,);
  });
});
