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

  test("clearing the query invalidates an in-flight response", async () => {
    const gate = Promise.withResolvers<Response>();
    handler = async () => gate.promise;
    const s = fresh();
    s.worldId = "w1";
    s.q = "tide";
    const first = s.runQuery();

    s.q = "";
    await s.runQuery();
    expect(s.chunks,).toHaveLength(0,);
    expect(s.queried,).toBe("",);

    gate.resolve(Response.json({ chunks: [chunk(),], },),);
    await first;
    expect(s.chunks,).toHaveLength(0,);
    expect(s.queried,).toBe("",);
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

describe("ragPanel file upload", () => {
  test("valid .txt posts multipart with worldId, file bytes and no JSON content type", async () => {
    handler = async (url,) =>
      url.includes("?",)
        ? Response.json(listBody([doc(),],),)
        : Response.json({ documentId: "d1", },);

    const s = fresh();
    s.worldId = "w1";
    const file = new File(["file body",], "notes.txt", { type: "text/plain", },);
    s.onFileChosen(file,);
    await s.uploadFileDoc();

    expect(calls.map((c,) => c.url),).toEqual([
      "/api/v1/rag/documents",
      "/api/v1/rag/documents?worldId=w1&page=1&pageSize=20",
    ],);

    const opts = calls[0]!.opts!;
    expect(opts.body,).toBeInstanceOf(FormData,);
    const form = opts.body as FormData;
    expect(form.get("worldId",),).toBe("w1",);
    const sent = form.get("file",) as File;
    expect(sent.name,).toBe("notes.txt",);
    expect(await sent.text(),).toBe("file body",);
    expect(form.has("chatId",),).toBe(false,);
    expect((opts.headers as Record<string, string> | undefined)?.["Content-Type"],).toBeUndefined();
    expect(s.uploadDone,).toBe(true,);
    expect(s.uploadError,).toBe(false,);
  });

  test("accepts a .pdf and sends the picked title when set", async () => {
    handler = async (url,) =>
      url.includes("?",) ? Response.json(listBody([],),) : Response.json({ documentId: "d2", },);

    const s = fresh();
    s.worldId = "w1";
    s.uploadTitle = "Manual";
    s.onFileChosen(new File(["%PDF-1.4 fake",], "guide.pdf", { type: "application/pdf", },),);
    await s.uploadFileDoc();

    const form = calls[0]!.opts!.body as FormData;
    expect((form.get("file",) as File).name,).toBe("guide.pdf",);
    expect(form.get("title",),).toBe("Manual",);
    expect(s.uploadDone,).toBe(true,);
  });

  test("disallowed extension is rejected locally without fetching", async () => {
    const s = fresh();
    s.worldId = "w1";
    s.onFileChosen(new File(["x",], "doc.exe", { type: "application/octet-stream", },),);
    await s.uploadFileDoc();
    expect(calls,).toHaveLength(0,);
    expect(s.uploadError,).toBe(true,);
  });

  test("server error surfaces in uploadError", async () => {
    handler = async () => new Response('{"message":"nope"}', { status: 422, },);

    const s = fresh();
    s.worldId = "w1";
    s.onFileChosen(new File(["body",], "notes.md", { type: "text/markdown", },),);
    await s.uploadFileDoc();
    expect(calls,).toHaveLength(1,);
    expect(s.uploadError,).toBe(true,);
    expect(s.uploadDone,).toBe(false,);
    expect(s.uploading,).toBe(false,);
  });

  test("missing worldId is rejected locally without fetching", async () => {
    const s = fresh();
    s.onFileChosen(new File(["body",], "notes.txt", { type: "text/plain", },),);
    await s.uploadFileDoc();
    expect(calls,).toHaveLength(0,);
    expect(s.uploadError,).toBe(true,);
  });

  test("paste-text flow still sends JSON", async () => {
    handler = async (url,) =>
      url.includes("?",) ? Response.json(listBody([],),) : Response.json({ documentId: "d3", },);

    const s = fresh();
    s.worldId = "w1";
    s.uploadText = "pasted";
    await s.upload();
    const opts = calls[0]!.opts!;
    expect(opts.headers,).toEqual({ "Content-Type": "application/json", },);
    expect(opts.body,).toBe(JSON.stringify({ worldId: "w1", text: "pasted", },),);
    expect(opts.body,).not.toBeInstanceOf(FormData,);
  });
});

describe("ragPanel document actions", () => {
  test("deleteDocument sends DELETE and refreshes the current page", async () => {
    handler = async (url,) =>
      url.includes("?",)
        ? Response.json(listBody([doc({ id: "d2", title: "Lore", },),], 2,),)
        : new Response(null, { status: 204, },);

    const s = fresh();
    s.worldId = "w1";
    s.page = 2;
    await s.deleteDocument("d1/a",);
    expect(calls.map((c,) => c.url),).toEqual([
      "/api/v1/rag/documents/d1%2Fa",
      "/api/v1/rag/documents?worldId=w1&page=2&pageSize=20",
    ],);

    expect(calls[0]?.opts?.method,).toBe("DELETE",);
    expect(s.documents.map((d,) => d.id),).toEqual(["d2",],);
    expect(s.docActionBusy,).toBeNull();
    expect(s.docActionError,).toBe(false,);
  });

  test("reindexDocument posts reindex, refreshes, and clears a prior error", async () => {
    handler = async (url,) =>
      url.includes("?",)
        ? Response.json(listBody([doc({ status: "ready", chunkCount: 5, },),],),)
        : Response.json({ documentId: "d1", status: "ready", chunks: 5, embeddingIds: ["e1",], },);

    const s = fresh();
    s.worldId = "w1";
    s.docActionError = true;
    await s.reindexDocument("d1",);
    expect(calls[0]?.url,).toBe("/api/v1/rag/documents/d1/reindex",);
    expect(calls[0]?.opts?.method,).toBe("POST",);
    expect(s.documents[0]?.chunkCount,).toBe(5,);
    expect(s.docActionBusy,).toBeNull();
    expect(s.docActionError,).toBe(false,);
  });

  test("failed action response sets docActionError without refreshing", async () => {
    handler = async () => new Response('{"message":"denied"}', { status: 404, },);
    const s = fresh();
    s.worldId = "w1";
    await s.deleteDocument("d1",);
    expect(calls,).toHaveLength(1,);
    expect(s.docActionError,).toBe(true,);
    expect(s.docActionBusy,).toBeNull();
  });

  test("blocks overlapping actions while one is busy", async () => {
    let release!: () => void;
    handler = async (url,) =>
      url.includes("?",)
        ? Response.json(listBody([],),)
        : new Promise<Response>((resolve,) => {
          release = () => resolve(new Response(null, { status: 204, },),);
        },);

    const s = fresh();
    s.worldId = "w1";
    const first = s.deleteDocument("d1",);
    expect(s.docActionBusy,).toBe("d1",);
    await s.reindexDocument("d2",);
    expect(calls,).toHaveLength(1,);
    release();
    await first;
    expect(s.docActionBusy,).toBeNull();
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

describe("ragPanel config hint", () => {
  test("loads query budget and formats the label", async () => {
    handler = async () =>
      Response.json({
        topK: { default: 8, max: 20, },
        queryRateLimit: { windowMs: 60000, maxRequests: 30, },
      },);

    const s = fresh();
    await s.loadConfig();
    expect(calls[0]?.url,).toBe("/api/v1/rag/config",);
    expect(s.configLoaded,).toBe(true,);
    expect(s.topKDefault,).toBe(8,);
    expect(s.rateLimitMax,).toBe(30,);
    expect(s.configLabel(),).toBe("Top K 8 · 30 queries/min",);
  });

  test("failed config keeps the hint hidden without breaking search", async () => {
    handler = async (url,) =>
      url === "/api/v1/rag/config"
        ? new Response("nope", { status: 503, },)
        : url.includes("/history",)
        ? Response.json({ items: [], },)
        : Response.json({ chunks: [chunk(),], },);

    const s = fresh();
    s.worldId = "w1";
    s.q = "tide gate";
    await s.init();
    expect(s.configLoaded,).toBe(false,);
    expect(s.historyLoaded,).toBe(true,);
    await s.runQuery();
    expect(s.queryError,).toBe(false,);
    expect(s.chunks,).toHaveLength(1,);
  });
});

describe("ragPanel citations", () => {
  test("exposes citation helpers for rendered hits", () => {
    const s = fresh();
    const hit = chunk({ sourceUri: "https://example.com/notes", },);
    expect(s.citationLabel(hit, 0,),).toBe("[1] Notes — manual/w1:notes",);
    expect(s.citationSegments(hit, "tide",).some((seg,) => seg.hit),).toBe(true,);
    expect(s.citationHref(hit,),).toBe("https://example.com/notes",);
    s.citationToggle(hit.chunkId,);
    expect(s.citationExpanded(hit.chunkId,),).toBe(true,);
  });
});
