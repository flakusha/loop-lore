// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { RagDocumentChunkDetail, RagDocumentDetail, RagDocumentDetailState, } from "./rag-document-detail";
import "./rag-document-detail";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  ragDocumentDetail?: () => RagDocumentDetailState;
};

const originalApiFetch = g.apiFetch;

let urls: string[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

function fresh(): RagDocumentDetailState {
  return g.ragDocumentDetail!() as RagDocumentDetailState;
}

const document: RagDocumentDetail = {
  id: "doc/1",
  sourceKind: "manual",
  sourceId: "src-1",
  sourceUri: null,
  title: "Lore notes",
  mimeType: "text/plain",
  byteSize: 42,
  worldId: "w1",
  chatId: null,
  status: "ready",
  chunkCount: 1,
  tokenCount: 7,
  updatedAt: "2026-12-30T00:00:00.000Z",
};

const chunk: RagDocumentChunkDetail = {
  id: "c1",
  index: 0,
  content: "<script>alert(1)</script>",
  tokenEstimate: 7,
  startOffset: 0,
  endOffset: 25,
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

describe("ragDocumentDetail", () => {
  test("show() encodes the id and renders document metadata and chunks", async () => {
    handler = async () => Response.json({ document, chunks: [chunk,], },);
    const state = fresh();
    expect(state.visible,).toBe(false,);

    const pending = state.show("doc/1",);
    expect(state.visible,).toBe(true,);
    expect(state.loading,).toBe(true,);
    await pending;

    expect(urls,).toEqual(["/api/v1/rag/documents/doc%2F1",],);
    expect(state.loading,).toBe(false,);
    expect(state.error,).toBe(false,);
    expect(state.document,).toEqual(document,);
    expect(state.chunks,).toEqual([chunk,],);
    expect(state.chunkLabel(0,),).toBe("Chunk 0",);
  });

  test("thrown 404 shows the error state without leaking content", async () => {
    handler = async () => {
      throw httpError(404,);
    };

    const state = fresh();
    await state.show("hidden",);

    expect(state.visible,).toBe(true,);
    expect(state.loading,).toBe(false,);
    expect(state.error,).toBe(true,);
    expect(state.document,).toBeNull();
    expect(state.chunks,).toEqual([],);
  });

  test("stale show() response never overwrites a newer one", async () => {
    let resolveFirst!: (res: Response,) => void;
    handler = async () => {
      if (urls.length === 1) {
        return new Promise<Response>((resolve,) => {
          resolveFirst = resolve;
        },);
      }

      return Response.json({ document: { ...document, title: "Newest", }, chunks: [], },);
    };

    const state = fresh();
    const first = state.show("old",);
    const second = state.show("new",);
    await second;
    resolveFirst(Response.json({ document, chunks: [chunk,], },),);
    await first;

    expect(state.document?.title,).toBe("Newest",);
    expect(state.chunks,).toEqual([],);
    expect(state.error,).toBe(false,);
  });

  test("close() hides the panel and discards an in-flight response", async () => {
    let resolveFirst!: (res: Response,) => void;
    handler = async () =>
      new Promise<Response>((resolve,) => {
        resolveFirst = resolve;
      },);

    const state = fresh();
    const pending = state.show("doc/1",);
    state.close();
    resolveFirst(Response.json({ document, chunks: [chunk,], },),);
    await pending;

    expect(state.visible,).toBe(false,);
    expect(state.loading,).toBe(false,);
    expect(state.error,).toBe(false,);
    expect(state.document,).toBeNull();
    expect(state.chunks,).toEqual([],);
  });
});
