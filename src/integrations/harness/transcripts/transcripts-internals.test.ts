// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import { dirname, join, } from "node:path";
import {
  collectOmpEntries,
  inspectOmpPath,
  parentSessionIdFrom,
} from "./adapters/omp-classify";
import { detectOmpRoot, listOmpSessionsDetailed, } from "./adapters/omp-sidecars";
import { newSink, writeMarkdown, } from "./export-format";
import {
  finalizeState,
  MAX_HITS,
  MAX_LIMIT,
  newState,
  normalizeQuery,
  searchTranscript,
} from "./search-core";
import type { ExportedSessionMeta, NormalizedExternalTranscript, } from "./types";

const SCRATCH_PARENT = join(process.cwd(), ".tmp",);
let base = "";
let root = "";

beforeEach(() => {
  fs.mkdirSync(SCRATCH_PARENT, { recursive: true, },);
  base = fs.mkdtempSync(join(SCRATCH_PARENT, "tx-internals-",),);
  root = join(base, "omp",);
  fs.mkdirSync(root, { recursive: true, },);
},);

afterEach(() => {
  if (base !== "") { fs.rmSync(base, { recursive: true, force: true, },); }
},);

function writeJsonl(path: string, lines: unknown[],): void {
  fs.mkdirSync(dirname(path,), { recursive: true, },);
  fs.writeFileSync(
    path,
    lines.map((line,) => typeof line === "string" ? line : JSON.stringify(line,)).join("\n",) + "\n",
  );
}

describe("OMP classification helpers", () => {
  test("parentSessionIdFrom handles ids, paths and uuid-suffixed stems", () => {
    expect(parentSessionIdFrom("parent-id",),).toBe("parent-id",);
    expect(parentSessionIdFrom("/home/alice/.omp/sessions/parent.jsonl",),).toBe("parent",);
    expect(
      parentSessionIdFrom("/sessions/child_123e4567-e89b-12d3-a456-426614174000.jsonl",),
    ).toBe("123e4567-e89b-12d3-a456-426614174000",);

    expect(parentSessionIdFrom("   ",),).toBeUndefined();
  });

  test("inspectOmpPath classifies sidecars and session heads", () => {
    expect(inspectOmpPath(join(root, "changes.jsonl",), "changes.jsonl",),).toMatchObject({
      chat: false,
      skipKind: "changes_journal",
    },);

    expect(inspectOmpPath(join(root, "local", "run.log",), "local/run.log",),).toMatchObject({
      chat: false,
      skipKind: "log_file",
      skipReason: "local_log_file",
    },);

    expect(inspectOmpPath(join(root, "notes.md",), "notes.md",),).toMatchObject({
      chat: false,
      skipKind: "markdown_summary",
    },);

    expect(inspectOmpPath(join(root, "data.bin",), "data.bin",),).toMatchObject({
      chat: false,
      skipKind: "other_file",
    },);

    const sessionFile = join(root, "chat.jsonl",);
    writeJsonl(sessionFile, [
      {
        type: "session",
        id: "sess-1",
        parentSession: "/home/alice/parent.jsonl",
        cwd: "/home/alice/work",
        timestamp: "2026-01-01T00:00:00Z",
      },
      { type: "message", message: { role: "user", content: [{ type: "text", text: "hi", },], }, },
    ],);

    expect(inspectOmpPath(sessionFile, "chat.jsonl",),).toMatchObject({
      chat: true,
      sessionId: "sess-1",
      parentSessionId: "parent",
      startedAt: "2026-01-01T00:00:00Z",
    },);

    const eventFile = join(root, "events.jsonl",);
    writeJsonl(eventFile, [{ type: "event", kind: "x", },],);
    expect(inspectOmpPath(eventFile, "events.jsonl",),).toMatchObject({
      chat: false,
      skipKind: "non_session_jsonl",
      skipReason: "non_session_jsonl:event",
    },);

    const brokenFile = join(root, "broken.jsonl",);
    writeJsonl(brokenFile, ["{bad",],);
    expect(inspectOmpPath(brokenFile, "broken.jsonl",),).toMatchObject({
      chat: false,
      skipKind: "malformed_jsonl",
    },);
  });

  test("collectOmpEntries walks without following symlinks and counts sidecars", () => {
    writeJsonl(join(root, "chat.jsonl",), [
      { type: "session", id: "sess-1", timestamp: "2026-01-01T00:00:00Z", },
    ],);

    writeJsonl(join(root, "changes.jsonl",), [{ type: "change", path: "a", },],);
    writeJsonl(join(root, "__advisor.jsonl",), [{ type: "advisor", note: "hi", },],);
    writeJsonl(join(root, "events.jsonl",), [{ type: "event", kind: "x", },],);
    fs.writeFileSync(join(root, "summary.md",), "# Summary\n",);
    fs.mkdirSync(join(root, "blobs", "aa",), { recursive: true, },);
    fs.writeFileSync(join(root, "blobs", "aa", "blob.bin",), "blob",);
    fs.mkdirSync(join(root, "local",), { recursive: true, },);
    fs.writeFileSync(join(root, "local", "run.log",), "log line\n",);
    fs.writeFileSync(join(base, "outside.jsonl",), "{}\n",);
    fs.symlinkSync(join(base, "outside.jsonl",), join(root, "escape.jsonl",),);

    const collected = collectOmpEntries(root, { limit: 10, },);
    expect(collected.chatFiles.map((entry,) => entry.inspection.sessionId),).toEqual(["sess-1",],);
    const kinds = collected.sidecars.map((entry,) => entry.kind);
    expect(kinds,).toContain("changes_journal",);
    expect(kinds,).toContain("advisor_sidecar",);
    expect(kinds,).toContain("blobs_directory",);
    expect(kinds,).toContain("log_file",);
    expect(kinds,).toContain("markdown_summary",);
    expect(kinds,).toContain("symlink",);
    expect(collected.sidecarCount,).toBeGreaterThanOrEqual(6,);
    expect(collected.scanned,).toBeGreaterThan(0,);
    expect(collected.truncated,).toBe(false,);
  });

  test("detectOmpRoot and listOmpSessionsDetailed use the same bounded listing", async () => {
    writeJsonl(join(root, "chat.jsonl",), [
      { type: "session", id: "sess-1", timestamp: "2026-01-01T00:00:00Z", },
      { type: "message", message: { role: "user", content: [{ type: "text", text: "hi", },], }, },
    ],);

    expect(detectOmpRoot(root,),).toBe(true,);
    expect(detectOmpRoot(join(base, "missing",),),).toBe(false,);

    const listed = await listOmpSessionsDetailed(root, {
      limit: 10,
      maxBytes: 1024 * 1024,
      maxTurns: 100,
    },);

    expect(listed.sessions.map((s,) => s.sessionId),).toEqual(["sess-1",],);
    expect(listed.sessions[0],).toMatchObject({ kind: "omp", format: "jsonl", },);
    expect(listed.scanned,).toBeGreaterThan(0,);
  });
});

describe("transcript export formatting", () => {
  test("newSink and writeMarkdown serialize redacted markdown within a byte budget", () => {
    const sink = newSink(100_000,);
    expect(sink,).toEqual({ parts: [], bytes: 0, maxBytes: 100_000, truncated: false, },);

    const ref = {
      kind: "omp" as const,
      locator: "/redacted/chat.jsonl",
      locatorHash: "hash-1",
      sessionId: "sess-1",
      format: "jsonl" as const,
    };

    const transcript: NormalizedExternalTranscript = {
      source: { ...ref, },
      turns: [{
        text: "hello sk-abcdefgh12345678",
        thinking: ["a thought",],
        modes: [],
        toolCalls: [{ id: "c1", name: "read", kind: "read", arguments: '{"path":"x"}', },],
        toolResults: [{ toolCallId: "c1", name: "read", status: "completed", content: "ok", error: false, },],
        rawType: "assistant",
        timestamp: "2026-01-01T00:00:00Z",
      },],
      warnings: [],
      redaction: { mode: "strict", secretsRedacted: true, },
    };

    const meta: ExportedSessionMeta = {
      source: "omp",
      locatorHash: "hash-1",
      sessionId: "sess-1",
      label: "sess-1",
      format: "jsonl",
      turnCount: 1,
    };

    writeMarkdown(sink, [meta,], [{ ref, transcript, },], {
      parentSession: "redacted-parent",
      forkTrigger: "task",
      rootSessionId: "sess-1",
      children: [{ sessionId: "sess-2", label: "child", },],
    },);

    const out = sink.parts.join("",);
    expect(out,).toContain("# Transcript export",);
    expect(out,).toContain("## Session sess-1",);
    expect(out,).toContain("### Turn 1 - assistant (2026-01-01T00:00:00Z)",);
    expect(out,).toContain("hello",);
    expect(out,).not.toContain("sk-abcdefgh12345678",);
    expect(out,).toContain("**Thinking**",);
    expect(out,).toContain("**Tool call** `read` (c1)",);
    expect(out,).toContain("**Tool result** `read` (completed)",);
    expect(sink.truncated,).toBe(false,);

    const tiny = newSink(10,);
    writeMarkdown(tiny, [meta,], [{ ref, transcript, },], { children: [], },);
    expect(tiny.truncated,).toBe(true,);
  });
});

describe("transcript search core", () => {
  const transcript: NormalizedExternalTranscript = {
    source: {
      kind: "omp",
      locator: "/redacted/chat.jsonl",
      locatorHash: "hash-1",
      sessionId: "sess-1",
      label: "chat",
      format: "jsonl",
    },
    turns: [{
      text: "first needle",
      thinking: ["thinking needle",],
      modes: [],
      toolCalls: [{ id: "c1", name: "read", kind: "read", arguments: '{"q":"needle"}', },],
      toolResults: [{ toolCallId: "c1", name: "read", status: "completed", content: "result needle", error: false, },],
      rawType: "assistant",
      timestamp: "2026-01-01T00:00:00Z",
    },],
    warnings: [],
    redaction: { mode: "strict", secretsRedacted: true, },
  };

  test("query normalization and state cloning enforce bounds", () => {
    expect(normalizeQuery({ query: "  needle  ", },),).toBe("needle",);
    expect(() => normalizeQuery({ query: "   ", },)).toThrow("search query is required",);
    expect(() => normalizeQuery({ query: "x".repeat(201,), },)).toThrow("search query is too long",);
    expect(MAX_LIMIT,).toBe(100,);
    expect(MAX_HITS,).toBe(500,);
    expect(newState({ query: "needle", limit: 999, caseSensitive: true, }, "needle",),).toMatchObject({
      query: "needle",
      caseSensitive: true,
      limit: MAX_LIMIT,
      results: [],
      total: 0,
      capped: false,
      scannedTurns: 0,
    },);

    expect(newState({ query: "needle", }, "needle",).limit,).toBe(20,);
  });

  test("searchTranscript finds fields, limits results and finalizeState marks truncation", () => {
    const state = newState({ query: "needle", limit: 2, }, "needle",);
    searchTranscript("omp", "sources", "hash-1", { sessionId: "sess-1", label: "chat", }, transcript, state,);
    expect(state.total,).toBe(4,);
    expect(state.results,).toHaveLength(2,);
    expect(state.results.map((hit,) => hit.field),).toEqual(["text", "thinking",],);
    expect(state.scannedTurns,).toBe(1,);
    const result = finalizeState(state, "sources", 1,);
    expect(result.truncated,).toBe(true,);
    expect(result.capped,).toBe(false,);
    expect(result.scannedSessions,).toBe(1,);
  });

  test("searchTranscript caps total hits at MAX_HITS", () => {
    const turns = Array.from({ length: MAX_HITS + 1, }, (_, index,) => ({
      text: `hit ${index}`,
      thinking: [],
      modes: [],
      toolCalls: [],
      toolResults: [],
    }),);

    const state = newState({ query: "hit", limit: 5, }, "hit",);
    searchTranscript("omp", "imported", "hash-1", {}, {
      ...transcript,
      turns,
    }, state,);

    expect(state.capped,).toBe(true,);
    expect(state.total,).toBe(MAX_HITS,);
    expect(state.results,).toHaveLength(5,);
    expect(finalizeState(state, "imported", 1,).capped,).toBe(true,);
  });
});
