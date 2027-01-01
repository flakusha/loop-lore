// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * External transcripts section: sources → sessions → preview/import, with
 * refusals landing in the section's own error channel (never an empty
 * list that reads as "nothing found").
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import {
  filterTranscriptSessions,
  harnessTranscripts,
  type HarnessTranscriptsState,
  TRANSCRIPT_IMPORT_URL,
  TRANSCRIPT_PREVIEW_URL,
} from "./admin-harness-transcripts";

type FetchHandler = (url: string, opts?: { method?: string; body?: string },) => Promise<Response>;

const globalState = globalThis as unknown as {
  apiFetch?: FetchHandler;
};

const localeHost = globalThis as unknown as { __localeStrings?: unknown };
const originalFetch = globalState.apiFetch;
const originalLocale = localeHost.__localeStrings;
let handler: FetchHandler = async () => Response.json({ sources: [], },);
let calls: { url: string; method?: string; body?: string }[] = [];

const EN = JSON.parse(
  readFileSync(join(import.meta.dir, "../../public/locales/en.json",), "utf8",),
) as Record<string, unknown>;

beforeEach(() => {
  calls = [];
  localeHost.__localeStrings = EN;
  handler = async () => Response.json({ sources: [], },);
  globalState.apiFetch = (url: string, opts?: { method?: string; body?: string },) => {
    calls.push({ url, method: opts?.method, body: opts?.body, },);
    return handler(url, opts,);
  };
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  localeHost.__localeStrings = originalLocale;
},);

function freshState(): HarnessTranscriptsState {
  return { ...harnessTranscripts, } as HarnessTranscriptsState;
}

const SOURCES = {
  sources: [
    { kind: "codex", enabled: true, available: false, rootCount: 0, },
    { kind: "claude-code", enabled: true, available: true, rootCount: 2, },
  ],
};

const SESSIONS = {
  sessions: [
    {
      locator: "/home/op/.claude/projects/ws/sess-1.jsonl",
      sessionId: "sess-1",
      workspacePath: "/home/op/ws",
      format: "jsonl",
      startedAt: "2026-12-30T10:00:00.000Z",
      updatedAt: "2026-12-30T11:00:00.000Z",
      sizeBytes: 1234,
    },
  ],
};

describe("harness transcripts slice", () => {
  test("load picks the first available source and lists its sessions", async () => {
    handler = async (url,) => {
      if (url.includes("/sources",)) { return Response.json(SOURCES,); }
      if (url.includes("/sessions",)) { return Response.json(SESSIONS,); }
      throw new Error(`unexpected ${url}`,);
    };

    const state = freshState();
    await state.loadHarnessTranscripts();

    expect(state.harnessTranscriptsError,).toBe("",);
    expect(state.harnessTranscriptSourceKind,).toBe("claude-code",);
    expect(state.harnessTranscriptSources.length,).toBe(2,);
    expect(state.harnessTranscriptSessions.length,).toBe(1,);
    expect(state.harnessTranscriptSessions[0]?.sessionId,).toBe("sess-1",);
    expect(calls.some((c,) => c.url.includes("source=claude-code",)),).toBe(true,);
  });

  test("a refused sources call shows the section error, not an empty list", async () => {
    handler = async () => {
      throw Object.assign(new Error("disabled",), { status: 503, },);
    };

    const state = freshState();
    await state.loadHarnessTranscripts();

    expect(state.harnessTranscriptSources,).toEqual([],);
    expect(state.harnessTranscriptsError.length,).toBeGreaterThan(0,);
  });

  test("preview posts source/locator/sessionId and renders turn lines", async () => {
    handler = async (url,) => {
      if (url === TRANSCRIPT_PREVIEW_URL) {
        return Response.json({
          source: { kind: "claude-code", sessionId: "sess-1", locator: "/x/sess-1.jsonl", },
          turns: [
            {
              text: "hello world",
              thinking: [],
              toolCalls: [{ id: "t1", },],
              toolResults: [],
              timestamp: "2026-12-30T10:00:00.000Z",
            },
          ],
          warnings: [],
        },);
      }

      throw new Error(`unexpected ${url}`,);
    };

    const state = freshState();
    state.harnessTranscriptSourceKind = "claude-code";
    const row = {
      key: "/x/sess-1.jsonl\nsess-1",
      locator: "/x/sess-1.jsonl",
      sessionId: "sess-1",
      workspacePath: "/x",
      format: "jsonl",
      startedAt: "—",
      updatedAt: "—",
      sizeBytes: "1",
    };

    await state.previewHarnessTranscript(row,);

    const previewCall = calls.find((c,) => c.url === TRANSCRIPT_PREVIEW_URL);
    expect(JSON.parse(previewCall?.body ?? "{}",),).toEqual({
      source: "claude-code",
      locator: "/x/sess-1.jsonl",
      sessionId: "sess-1",
    },);

    expect(state.harnessTranscriptPreviewLines.join("\n",),).toContain("hello world",);
    expect(state.harnessTranscriptPreviewLines.join("\n",),).toContain("1 tool calls",);
  });

  test("import records the stored id and lookup renders its status", async () => {
    handler = async (url,) => {
      if (url === TRANSCRIPT_IMPORT_URL) {
        return Response.json({ imported: { id: "imp-9", }, deduped: false, },);
      }

      if (url.includes("/imports/imp-9",)) {
        return Response.json({ import: { sourceKind: "claude-code", turnCount: 4, }, },);
      }

      throw new Error(`unexpected ${url}`,);
    };

    const state = freshState();
    state.harnessTranscriptSourceKind = "claude-code";
    await state.importHarnessTranscript({
      key: "/x/loc\n",
      locator: "/x/loc",
      sessionId: "—",
      workspacePath: "—",
      format: "—",
      startedAt: "—",
      updatedAt: "—",
      sizeBytes: "—",
    },);

    expect(state.harnessImportId,).toBe("imp-9",);
    expect(state.harnessImportStatus,).toContain("imp-9",);

    const importBody = JSON.parse(calls.find((c,) => c.url === TRANSCRIPT_IMPORT_URL)?.body ?? "{}",);
    expect(importBody,).toEqual({ source: "claude-code", locator: "/x/loc", },);

    await state.loadHarnessTranscriptImport();
    expect(state.harnessImportStatus,).toContain("claude-code",);
    expect(state.harnessImportStatus,).toContain("4",);
  });

  test("filter narrows loaded sessions client-side", () => {
    const rows = [
      {
        key: "a",
        locator: "/x/alpha.jsonl",
        sessionId: "alpha",
        workspacePath: "/x",
        format: "jsonl",
        startedAt: "—",
        updatedAt: "—",
        sizeBytes: "1",
      },
      {
        key: "b",
        locator: "/x/beta.jsonl",
        sessionId: "beta",
        workspacePath: "/y",
        format: "jsonl",
        startedAt: "—",
        updatedAt: "—",
        sizeBytes: "1",
      },
    ];

    expect(filterTranscriptSessions(rows, "ALPHA",).map((r,) => r.sessionId),).toEqual(["alpha",],);
    expect(filterTranscriptSessions(rows, "  ",).length,).toBe(2,);
  });
});
