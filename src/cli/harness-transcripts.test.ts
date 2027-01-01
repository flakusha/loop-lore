// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeEach, describe, expect, it, } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, } from "node:path";
import { createLogger, } from "../logger";
import { setHarnessFetch, } from "./harness";
import { harnessTranscriptExport, harnessTranscriptSearch, writeTranscriptExportOutput, } from "./harness-transcripts";

createLogger({ level: "error", },);

const BASE = "http://transcripts.test";
const originalFetch = globalThis.fetch;
const originalBase = process.env.LOOP_LORE_API_BASE_URL;
const originalStateDir = process.env.LOOP_LORE_STATE_DIR;
const originalInstance = process.env.LOOP_LORE_INSTANCE;

interface CapturedCall {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

let calls: CapturedCall[] = [];
let stateDir = "";
let workDir = "";
let tmpRoot = "";

function stubFetch(payload: unknown, status = 200,): void {
  const stub = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1],): Promise<Response> => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body,) : undefined;
      calls.push({
        url: String(input,),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers,),
        body,
      },);

      return Response.json(payload, { status, },);
    },
    { preconnect: fetch.preconnect, },
  );

  setHarnessFetch(stub as typeof fetch,);
}

beforeEach(() => {
  calls = [];
  tmpRoot = join(process.cwd(), ".tmp",);
  mkdirSync(tmpRoot, { recursive: true, },);
  stateDir = mkdtempSync(join(tmpRoot, "ll-ht-",),);
  workDir = mkdtempSync(join(tmpRoot, "ll-ht-out-",),);
  process.env.LOOP_LORE_STATE_DIR = stateDir;
  process.env.LOOP_LORE_INSTANCE = `transcripts-${Math.random().toString(36,).slice(2,)}`;
  process.env.LOOP_LORE_API_BASE_URL = BASE;
},);

afterEach(() => {
  setHarnessFetch(originalFetch,);
  rmSync(stateDir, { recursive: true, force: true, },);
  rmSync(workDir, { recursive: true, force: true, },);
},);

afterAll(() => {
  const restore = (name: string, value: string | undefined,) => {
    if (value === undefined) { delete process.env[name]; }
    else { process.env[name] = value; }
  };

  restore("LOOP_LORE_API_BASE_URL", originalBase,);
  restore("LOOP_LORE_STATE_DIR", originalStateDir,);
  restore("LOOP_LORE_INSTANCE", originalInstance,);
},);

describe("transcript CLI search helper", () => {
  it("POSTs bounded search filters to the admin route", async () => {
    stubFetch({ search: { scope: "sources", results: [], total: 0, limit: 5, truncated: false, }, },);
    const result = await harnessTranscriptSearch({
      token: "tok",
      query: "needle",
      source: "omp",
      sessionId: "sess-1",
      scope: "sources",
      limit: "5",
      caseSensitive: true,
    },);

    expect(result.ok,).toBe(true,);
    expect(calls.length,).toBe(1,);
    expect(calls[0],).toMatchObject({
      url: `${BASE}/api/v1/harness/transcripts/search`,
      method: "POST",
      body: {
        query: "needle",
        source: "omp",
        sessionId: "sess-1",
        scope: "sources",
        limit: 5,
        caseSensitive: true,
      },
    },);

    expect(calls[0]?.headers.get("authorization",),).toBe("Bearer tok",);
  });

  it("omits empty optional filters and propagates route errors", async () => {
    stubFetch({ search: { results: [], }, },);
    await harnessTranscriptSearch({ token: "tok", query: "needle", limit: "", source: "", sessionId: "", },);
    expect(calls[0]?.body,).toEqual({ query: "needle", },);

    stubFetch({ error: "harness transcripts are disabled", }, 503,);
    const failed = await harnessTranscriptSearch({ token: "tok", query: "needle", },);
    expect(failed,).toMatchObject({ ok: false, status: 503, },);
    expect(failed.ok,).toBe(false,);
  });
});

describe("transcript CLI export helper", () => {
  it("POSTs export selection/format options and omits empties", async () => {
    stubFetch({ export: { format: "markdown", content: "# hi", }, },);
    const result = await harnessTranscriptExport({
      token: "tok",
      source: "omp",
      locator: "/root/parent.jsonl",
      sessionId: "parent-session",
      format: "markdown",
      includeChildren: true,
    },);

    expect(result.ok,).toBe(true,);
    expect(calls[0],).toMatchObject({
      url: `${BASE}/api/v1/harness/transcripts/export`,
      method: "POST",
      body: {
        source: "omp",
        locator: "/root/parent.jsonl",
        sessionId: "parent-session",
        format: "markdown",
        includeChildren: true,
      },
    },);

    expect(calls[0]?.headers.get("authorization",),).toBe("Bearer tok",);

    await harnessTranscriptExport({
      token: "tok",
      source: "omp",
      locator: "",
      sessionId: "",
      format: "",
      includeChildren: false,
    },);

    expect(calls[1]?.body,).toEqual({ source: "omp", },);
  });

  it("routes content to stdout data, enforces --yes for --out, and rejects symlinks", () => {
    const content = "{session}\n{turn}\n";
    const stdout = writeTranscriptExportOutput({ export: { content, }, }, {},);
    expect(stdout,).toMatchObject({
      ok: true,
      data: { written: false, bytes: Buffer.byteLength(content, "utf8",), content, },
    },);

    expect(writeTranscriptExportOutput({}, {},),).toMatchObject({
      ok: false,
      error: "export response is missing content",
    },);

    const outPath = join(workDir, "export.jsonl",);
    const gated = writeTranscriptExportOutput({ export: { content, }, }, { out: outPath, },);
    expect(gated.ok,).toBe(false,);
    expect(gated,).toMatchObject({ ok: false, status: 2, },);
    expect(gated.ok === false ? gated.error : "",).toContain("--yes",);
    expect(existsSync(outPath,),).toBe(false,);

    const written = writeTranscriptExportOutput({ export: { content, }, }, { out: outPath, yes: true, },);
    expect(written,).toMatchObject({
      ok: true,
      data: { written: true, out: outPath, bytes: Buffer.byteLength(content, "utf8",), },
    },);

    expect(readFileSync(outPath, "utf8",),).toBe(content,);

    const target = join(workDir, "target.txt",);
    const link = join(workDir, "link.jsonl",);
    writeFileSync(target, "keep",);
    symlinkSync(target, link,);
    const refused = writeTranscriptExportOutput({ content: "new", }, { out: link, yes: true, },);
    expect(refused.ok,).toBe(false,);
    expect(refused.ok === false ? refused.error : "",).toContain("symlink",);
    expect(readFileSync(target, "utf8",),).toBe("keep",);
  });
});
