// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// rag.ts uses the ambient apiFetch / location globals (no imports), so the
// transport is stubbed by overwriting globalThis.apiFetch. This file OWNS
// those globals for the duration of each test and restores them in
// afterEach — a leaked stub would hijack every other suite in this worker.
import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type {
  RagChunkHit,
  RagDocumentSummary,
  RagHistoryItem,
  RagPanelState,
} from "./types";
import "./rag";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  ragPanel?: () => Record<string, unknown>;
  location?: { search: string; assign: (url: string,) => void };
};

const originalApiFetch = g.apiFetch;
const originalLocation = g.location;

function fresh(): RagPanelState {
  return g.ragPanel!() as unknown as RagPanelState;
}

let calls: Array<{ url: string; opts?: RequestInit }> = [];
let handler: ApiFetchMock = async () => Response.json({},);

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = async (url: string, opts?: RequestInit,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.location = { search: "", assign: () => {}, };
},);

afterEach(() => {
  g.apiFetch = originalApiFetch;
  g.location = originalLocation;
},);

const doc = (over: Partial<RagDocumentSummary> = {},): RagDocumentSummary => ({
  id: "d1",
  sourceKind: "manual",
  sourceId: "w1:notes",
  sourceUri: null,
  title: "Notes",
  mimeType: "text/plain",
  byteSize: 42,
  worldId: "w1",
  chatId: null,
  status: "ready",
  chunkCount: 3,
  tokenCount: 9,
  updatedAt: "2026-12-20T00:00:00.000Z",
  ...over,
});

const listBody = (rows: RagDocumentSummary[], totalPages = 1,) => ({
  data: rows,
  pagination: { total: rows.length, page: 1, pageSize: 20, totalPages, },
});

const chunk = (over: Partial<RagChunkHit> = {},): RagChunkHit => ({
  chunkId: "c1",
  documentId: "d1",
  sourceKind: "manual",
  sourceId: "w1:notes",
  title: "Notes",
  content: "the tide gate opens at dawn",
  score: 0.9,
  chunkIndex: 0,
  ...over,
});

describe("ragPanel loadDocuments", () => {
  test("maps paginated metadata rows and pagination", async () => {
    handler = async () => Response.json(listBody([doc(), doc({ id: "d2", title: "Lore", },),], 3,),);
    const s = fresh();
    s.worldId = "w1";
    await s.loadDocuments(2,);
    expect(calls[0]?.url,).toBe("/api/v1/rag/documents?worldId=w1&page=2&pageSize=20",);
    expect(s.documents.map((d,) => d.id),).toEqual(["d1", "d2",],);
    expect(s.page,).toBe(2,);
    expect(s.totalPages,).toBe(3,);
    expect(s.canPrevPage(),).toBe(true,);
    expect(s.canNextPage(),).toBe(true,);
    expect(s.docsLoaded,).toBe(true,);
  });

  test("no world scope skips the fetch", async () => {
    const s = fresh();
    await s.loadDocuments(1,);
    expect(calls,).toHaveLength(0,);
    expect(s.documents,).toHaveLength(0,);
  });

  test("failed fetch sets the error state", async () => {
    handler = async () => new Response("nope", { status: 404, },);
    const s = fresh();
    s.worldId = "w1";
    await s.loadDocuments(1,);
    expect(s.docsError,).toBe(true,);
    expect(s.documents,).toHaveLength(0,);
  });
});

describe("ragPanel runQuery", () => {
  test("posts the query with world scope and maps chunks", async () => {
    handler = async () => Response.json({ chunks: [chunk(),], },);
    const s = fresh();
    s.worldId = "w1";
    s.q = "  tide gate  ";
    await s.runQuery();
    expect(calls[0]?.url,).toBe("/api/v1/rag/query",);
    expect(calls[0]?.opts?.method,).toBe("POST",);
    expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({
      query: "tide gate",
      scope: { worldId: "w1", },
    },);

    expect(s.chunks.map((c,) => c.chunkId),).toEqual(["c1",],);
    expect(s.queried,).toBe("tide gate",);
  });

  test("blank query resets without fetching", async () => {
    const s = fresh();
    s.worldId = "w1";
    s.q = "   ";
    await s.runQuery();
    expect(calls,).toHaveLength(0,);
    expect(s.chunks,).toHaveLength(0,);
  });

  test("noResultsLabel interpolates the queried text", () => {
    const s = fresh();
    s.queried = "tide";
    expect(s.noResultsLabel(),).toBe('No results for "tide"',);
  });
});

describe("ragPanel loadHistory", () => {
  test("empty v1 history maps to an empty loaded list", async () => {
    handler = async () => Response.json({ items: [], },);
    const s = fresh();
    await s.loadHistory();
    expect(calls[0]?.url,).toBe("/api/v1/rag/history",);
    expect(s.history,).toEqual([],);
    expect(s.historyLoaded,).toBe(true,);
  });

  test("history rows map through when a storing slice fills them", async () => {
    const item: RagHistoryItem = { timestamp: "2026-12-20T00:00:00.000Z", surface: "panel", hitCount: 2, };
    handler = async () => Response.json({ items: [item,], },);
    const s = fresh();
    await s.loadHistory();
    expect(s.history,).toEqual([item,],);
  });
});

describe("ragPanel upload", () => {
  test("posts worldId/title/text then refreshes documents", async () => {
    handler = async (url,) =>
      url.includes("?",)
        ? Response.json(listBody([doc(),],),)
        : Response.json({ documentId: "d1", },);

    const s = fresh();
    s.worldId = "w1";
    s.uploadTitle = "Notes";
    s.uploadText = "body text";
    await s.upload();
    expect(calls.map((c,) => c.url),).toEqual([
      "/api/v1/rag/documents",
      "/api/v1/rag/documents?worldId=w1&page=1&pageSize=20",
    ],);

    expect(s.uploadDone,).toBe(true,);
    expect(s.uploadText,).toBe("",);
    expect(s.documents,).toHaveLength(1,);
  });

  test("blank text is rejected locally without fetching", async () => {
    const s = fresh();
    s.worldId = "w1";
    s.uploadText = "  ";
    await s.upload();
    expect(calls,).toHaveLength(0,);
    expect(s.uploadError,).toBe(true,);
  });
});

describe("ragPanel init", () => {
  test("seeds worldId from the URL and loads the first page", async () => {
    g.location = { search: "?worldId=w9", assign: () => {}, };
    handler = async (url,) =>
      url.includes("/history",)
        ? Response.json({ items: [], },)
        : Response.json(listBody([doc({ worldId: "w9", },),],),);

    const s = fresh();
    await s.init();
    expect(s.worldId,).toBe("w9",);
    expect(s.documents,).toHaveLength(1,);
    expect(s.historyLoaded,).toBe(true,);
  });
});
