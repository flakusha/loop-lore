// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  buildPreviewText,
  createHarnessTranscriptsPage,
  type TranscriptSessionRow,
} from "./admin-harness-transcripts";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

let handler: ApiFetchMock = async () => Response.json({},);
let calls: { url: string; opts?: RequestInit }[] = [];

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = async (url, opts,) => {
    calls.push({ url: String(url,), opts, },);
    const res = await handler(url, opts,);
    if (res.ok) { return res; }
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text,);
    } catch { /* plain-text error body */ }

    throw Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
  };
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

function firstCall() {
  for (const c of calls) { return c; }
  throw new Error("expected an apiFetch call",);
}

const row: TranscriptSessionRow = {
  locatorHash: "h1",
  locator: "/root/sess-1.jsonl",
  sessionId: "sess-1",
  workspacePath: "/work/proj",
  format: "jsonl",
  updatedAt: "2026-01-02T00:00:00Z",
};

test("init loads sources then sessions for the first source", async () => {
  const page = createHarnessTranscriptsPage();
  handler = async (url,) =>
    String(url,).includes("/sources",)
      ? Response.json({ enabled: true, sources: [{ kind: "omp", enabled: true, rootCount: 1, available: true, },], },)
      : Response.json({ source: "omp", sessions: [row,], },);

  await page.init();

  expect(calls.map((c,) => c.url),).toEqual([
    "/api/v1/harness/transcripts/sources",
    "/api/v1/harness/transcripts/sessions?source=omp&limit=50",
  ],);

  expect(page.htSource,).toBe("omp",);
  expect(page.htSessions,).toEqual([row,],);
  expect(page.htBusy,).toBe(false,);
});

test("htFiltered searches sessionId/locator/workspace/format client-side", async () => {
  const page = createHarnessTranscriptsPage();
  page.htSessions = [row, {
    ...row,
    locatorHash: "h2",
    locator: "/other",
    sessionId: "sess-2",
    workspacePath: "/other",
    format: "sqlite",
  },];

  page.htSearch = " WORK/PROJ ";
  expect(page.htFiltered(),).toEqual([row,],);
  page.htSearch = "sqlite";
  expect(page.htFiltered().map((s,) => s.sessionId),).toEqual(["sess-2",],);
  page.htSearch = "";
  expect(page.htFiltered(),).toHaveLength(2,);
});

test("previewSession POSTs source+locator+sessionId and flattens turns to bounded text", async () => {
  const page = createHarnessTranscriptsPage();
  page.htSource = "omp";
  handler = async () =>
    Response.json({
      preview: {
        source: { kind: "omp", format: "jsonl", },
        warnings: ["w1",],
        turns: [{
          timestamp: "2026-01-01T00:00:00Z",
          model: "m1",
          text: "hello <b>world</b>",
          thinking: ["thinking…",],
          toolCalls: [{ name: "read", arguments: '{"path":"x"}', },],
          toolResults: [{ name: "read", status: "completed", content: "file body", error: false, },],
        },],
      },
    },);

  await page.previewSession(row,);

  expect(calls,).toHaveLength(1,);
  expect(firstCall().url,).toBe("/api/v1/harness/transcripts/preview",);
  expect(firstCall().opts?.method,).toBe("POST",);
  expect(JSON.parse(String(firstCall().opts?.body,),),).toEqual({
    source: "omp",
    locator: "/root/sess-1.jsonl",
    sessionId: "sess-1",
  },);

  expect(page.htPreviewText,).toContain("hello <b>world</b>",);
  expect(page.htPreviewText,).toContain("[tool] read",);
  expect(page.htPreviewText,).toContain("[result] file body",);
  expect(page.htPreviewTurnCount,).toBe(1,);
  expect(page.htPreviewWarnings,).toEqual(["w1",],);

  page.closePreview();
  expect(page.htPreviewText,).toBe("",);
  expect(page.htPreviewTurnCount,).toBe(0,);
});

test("previewSession omits sessionId when the row has none", async () => {
  const page = createHarnessTranscriptsPage();
  page.htSource = "omp";
  handler = async () => Response.json({ preview: { source: { kind: "omp", }, turns: [], warnings: [], }, },);

  await page.previewSession({ locatorHash: "h", locator: "/x", format: "jsonl", },);

  expect(JSON.parse(String(firstCall().opts?.body,),),).toEqual({ source: "omp", locator: "/x", },);
});

test("importSession POSTs to /import and records the imported id", async () => {
  const page = createHarnessTranscriptsPage();
  page.htSource = "omp";
  handler = async () => Response.json({ imported: { id: "imp-1", }, deduped: false, }, { status: 201, },);

  await page.importSession(row,);

  expect(firstCall().url,).toBe("/api/v1/harness/transcripts/import",);
  expect(firstCall().opts?.method,).toBe("POST",);
  expect(JSON.parse(String(firstCall().opts?.body,),),).toEqual({
    source: "omp",
    locator: "/root/sess-1.jsonl",
    sessionId: "sess-1",
  },);

  expect(page.htLastImportId,).toBe("imp-1",);
});

test("buildPreviewText caps output and flags truncation", () => {
  const built = buildPreviewText({
    source: { kind: "omp", },
    turns: [{ text: "x".repeat(100,), },],
  }, 40,);

  expect(built.text,).toHaveLength(40,);
  expect(built.truncated,).toBe(true,);
});

test("server errors surface in htError and clear busy", async () => {
  const page = createHarnessTranscriptsPage();
  page.htSource = "omp";
  handler = async () => Response.json({ error: "transcripts disabled", }, { status: 503, },);

  await page.loadSessions();

  expect(page.htError,).not.toBe("",);
  expect(page.htBusy,).toBe(false,);
  expect(page.htSessions,).toEqual([],);
});
