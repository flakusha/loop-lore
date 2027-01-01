// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import {
  boundedSearchExcerpt,
  exportTranscripts,
  type ImportedTranscriptRow,
  listSessionsForSourceDetailed,
  mergeSearchResults,
  previewByLocator,
  previewTranscript,
  searchImportedRows,
  searchTranscripts,
} from "./index";

let base: string;
let root: string;
let parentPath: string;
let childPath: string;

function tmpDir(): string {
  const tmp = join(process.cwd(), ".tmp",);
  mkdirSync(tmp, { recursive: true, },);
  return mkdtempSync(join(tmp, "tx-se-",),);
}

function writeJsonl(path: string, lines: unknown[],): void {
  writeFileSync(
    path,
    lines.map((line,) => typeof line === "string" ? line : JSON.stringify(line,)).join("\n",) + "\n",
  );
}

function cfgFor(dir: string,) {
  return {
    enabled: true,
    maxBytes: 1024 * 1024,
    maxTurns: 200,
    sources: [{ kind: "omp", enabled: true, roots: [dir,], },],
  } as never;
}

function writeFixture(): void {
  parentPath = join(root, "parent.jsonl",);
  childPath = join(root, "children", "child-review.jsonl",);
  mkdirSync(join(root, "children",), { recursive: true, },);
  writeJsonl(parentPath, [
    { type: "session", id: "parent-session", cwd: "/home/alice/workspace", timestamp: "2026-12-31T00:00:00Z", },
    {
      type: "message",
      id: "p1",
      timestamp: "2026-12-31T00:00:01Z",
      message: {
        role: "user",
        content: [{
          type: "text",
          text: "parentneedle Bearer abcdefghijklmnopqrstuvwxyz sk-abcdefgh12345678 /home/alice/file.txt",
        },],
      },
    },
    {
      type: "message",
      id: "p2",
      timestamp: "2026-12-31T00:00:02Z",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "parent needle thinking", },
          {
            type: "toolCall",
            id: "call-1",
            name: "read",
            kind: "read",
            arguments: { path: "/home/alice/file.txt", token: "sk-abcdefgh12345678", },
          },
        ],
      },
    },
    {
      type: "message",
      id: "p3",
      timestamp: "2026-12-31T00:00:03Z",
      message: {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "read",
        content: [{ type: "text", text: "tool result parentneedle ok", },],
      },
    },
    "{not-json-malformed",
  ],);

  writeJsonl(childPath, [
    {
      type: "session",
      id: "child-session",
      parentSession: "/home/alice/.omp/sessions/parent.jsonl",
      parentSessionId: "parent-session",
      forkTrigger: "task",
      cwd: "/home/alice/workspace",
      timestamp: "2026-12-31T00:05:00Z",
    },
    {
      type: "message",
      id: "c1",
      timestamp: "2026-12-31T00:05:01Z",
      message: { role: "assistant", content: [{ type: "text", text: "childneedle response", },], },
    },
  ],);

  writeJsonl(join(root, "changes.jsonl",), [{ type: "change", path: "a", },],);
  writeJsonl(join(root, "__advisor.jsonl",), [{ type: "advisor", note: "hi", },],);
  writeJsonl(join(root, "broken.jsonl",), ["{bad-json",],);
  writeJsonl(join(root, "events.jsonl",), [{ type: "event", kind: "x", },],);
  writeFileSync(join(root, "summary.md",), "# Summary\n",);
  mkdirSync(join(root, "blobs", "aa",), { recursive: true, },);
  writeFileSync(join(root, "blobs", "aa", "blob.bin",), "blob",);
  mkdirSync(join(root, "local",), { recursive: true, },);
  writeFileSync(join(root, "local", "run.log",), "log line\n",);

  const outside = join(base, "outside.jsonl",);
  writeJsonl(outside, [{
    type: "message",
    message: { role: "assistant", content: [{ type: "text", text: "outsideleak needle", },], },
  },],);

  symlinkSync(outside, join(root, "escape-link.jsonl",),);
}

beforeEach(() => {
  base = tmpDir();
  root = join(base, "root",);
  mkdirSync(root, { recursive: true, },);
  writeFixture();
},);

afterEach(() => {
  rmSync(base, { recursive: true, force: true, },);
},);

describe("OMP sidecar classification and lineage", () => {
  it("lists chat sessions only and reports sidecar skip counts/reasons", async () => {
    const cfg = cfgFor(root,);
    const report = await listSessionsForSourceDetailed(cfg, "omp", { limit: 20, },);
    expect(report.sessions.map((s,) => s.sessionId).sort(),).toEqual(["child-session", "parent-session",],);
    expect(report.sidecarCount,).toBe(8,);

    const byKind = new Map(report.sidecars.map((s,) => [s.kind, s,]),);
    expect(byKind.get("changes_journal",),).toMatchObject({ count: 1, reason: "tool_change_journal", },);
    expect(byKind.get("advisor_sidecar",),).toMatchObject({ count: 1, reason: "advisor_sidecar", },);
    expect(byKind.get("blobs_directory",),).toMatchObject({ count: 1, reason: "content_addressed_blobs", },);
    expect(byKind.get("log_file",),).toMatchObject({ count: 1, reason: "local_log_file", },);
    expect(byKind.get("markdown_summary",),).toMatchObject({ count: 1, reason: "session_summary_markdown", },);
    expect(byKind.get("malformed_jsonl",),).toMatchObject({ count: 1, reason: "malformed_or_empty_jsonl", },);
    expect(byKind.get("non_session_jsonl",),).toMatchObject({ count: 1, reason: "non_session_jsonl:event", },);
    expect(byKind.get("symlink",),).toMatchObject({ count: 1, },);
    expect(report.scanned,).toBeGreaterThan(0,);
    expect(report.truncated,).toBe(false,);

    const child = report.sessions.find((s,) => s.sessionId === "child-session");
    expect(child?.label,).toBe("child-review",);
    expect(child?.forkTrigger,).toBe("task",);
    expect(child?.parentSessionId,).toBe("parent-session",);
    expect(child?.parentSession,).toContain("[REDACTED]",);
    expect(child?.parentSession,).not.toContain("alice",);
  });

  it("rejects sidecars, traversal and symlink escape locators", async () => {
    const cfg = cfgFor(root,);
    await expect(previewByLocator(cfg, "omp", join(root, "changes.jsonl",),),).rejects.toThrow(/not a chat session/,);
    await expect(previewByLocator(cfg, "omp", join(root, "local", "run.log",),),).rejects.toThrow(
      /not a chat session/,
    );

    await expect(previewByLocator(cfg, "omp", join(root, "summary.md",),),).rejects.toThrow(/not a chat session/,);
    await expect(previewByLocator(cfg, "omp", "../outside.jsonl",),).rejects.toThrow();
    await expect(previewByLocator(cfg, "omp", join(root, "escape-link.jsonl",),),).rejects.toThrow();
    const refs = await listSessionsForSourceDetailed(cfg, "omp", { limit: 20, },);
    expect(refs.sessions.some((s,) => s.locator.includes("outside",)),).toBe(false,);
  });

  it("parses parent/child lineage and malformed-line warnings", async () => {
    const cfg = cfgFor(root,);
    const refs = await listSessionsForSourceDetailed(cfg, "omp", { limit: 20, },);
    const parentRef = refs.sessions.find((r,) => r.sessionId === "parent-session")!;
    const childRef = refs.sessions.find((r,) => r.sessionId === "child-session")!;
    const parent = await previewTranscript(cfg, "omp", parentRef,);
    const child = await previewTranscript(cfg, "omp", childRef,);
    expect(parent.source.label,).toBe("parent",);
    expect(parent.warnings,).toContain("malformed_lines_skipped",);
    expect(child.source.parentSessionId,).toBe("parent-session",);
    expect(child.source.forkTrigger,).toBe("task",);
    expect(child.source.parentSession,).not.toContain("alice",);
    expect(parent.turns.length,).toBe(2,);
    expect(parent.turns[1]?.toolCalls[0]?.name,).toBe("read",);
    expect(parent.turns[1]?.toolResults[0]?.content,).toContain("parentneedle",);
  });
});

describe("bounded transcript search", () => {
  it("returns redacted bounded excerpts with lineage and respects session limits", async () => {
    const cfg = cfgFor(root,);
    const result = await searchTranscripts(cfg, { query: "needle", limit: 2, },);
    expect(result.scope,).toBe("sources",);
    expect(result.results.length,).toBe(2,);
    expect(result.total,).toBeGreaterThanOrEqual(4,);
    expect(result.truncated,).toBe(true,);
    expect(result.capped,).toBe(false,);
    expect(result.scannedSessions,).toBe(2,);
    for (const hit of result.results) {
      expect(hit.source,).toBe("omp",);
      expect(hit.locatorHash.length,).toBeGreaterThan(10,);
      expect(hit.excerpt,).not.toContain("alice",);
      expect(hit.excerpt,).not.toContain("abcdefghijklmnopqrstuvwxyz",);
      expect(hit.excerpt,).not.toContain("sk-abcdefgh12345678",);
      expect(hit.excerpt.length,).toBeLessThanOrEqual(240,);
    }

    const child = await searchTranscripts(cfg, { query: "childneedle", source: "omp", },);
    expect(child.total,).toBe(1,);
    expect(child.results[0],).toMatchObject({
      sessionId: "child-session",
      label: "child-review",
      forkTrigger: "task",
      field: "text",
    },);

    expect(child.results[0]?.parentSession,).toContain("REDACTED",);
    expect(child.results[0]?.parentSession,).not.toContain("alice",);

    const filtered = await searchTranscripts(cfg, { query: "parentneedle", sessionId: "child-session", },);
    expect(filtered.total,).toBe(0,);
    expect(filtered.results,).toEqual([],);
    await expect(searchTranscripts(cfg, { query: "needle", source: "opencode", },),).rejects.toThrow(/not enabled/,);
    await expect(searchTranscripts(undefined, { query: "needle", },),).rejects.toThrow(/disabled/,);
  });

  it("redacts secrets even when the query matches a secret-bearing field", async () => {
    const cfg = cfgFor(root,);
    const result = await searchTranscripts(cfg, { query: "Bearer", },);
    expect(result.total,).toBeGreaterThanOrEqual(1,);
    for (const hit of result.results) {
      expect(hit.excerpt,).not.toContain("abcdefghijklmnopqrstuvwxyz",);
      expect(hit.excerpt,).toContain("[REDACTED]",);
    }

    const excerpt = boundedSearchExcerpt(
      `prefix needle Bearer abcdefghijklmnopqrstuvwxyz /home/alice/secret.txt sk-abcdefgh12345678`,
      "needle",
    );

    expect(excerpt,).toContain("needle",);
    expect(excerpt,).not.toContain("alice",);
    expect(excerpt,).not.toContain("abcdefghijklmnopqrstuvwxyz",);
    expect(excerpt,).not.toContain("sk-abcdefgh12345678",);
  });

  it("searches imported rows without cross-source leakage and caps huge matches", async () => {
    const cfg = cfgFor(root,);
    const refs = await listSessionsForSourceDetailed(cfg, "omp", { limit: 20, },);
    const childRef = refs.sessions.find((r,) => r.sessionId === "child-session")!;
    const preview = await previewTranscript(cfg, "omp", childRef,);
    const rows: ImportedTranscriptRow[] = [
      {
        source_kind: "omp",
        source_locator_hash: "hash-omp",
        source_session_id: "child-session",
        normalized_json: JSON.stringify(preview,),
      },
      {
        source_kind: "opencode",
        source_locator_hash: "hash-open",
        source_session_id: "open-session",
        normalized_json: JSON.stringify({
          source: { kind: "opencode", locatorHash: "hash-open", sessionId: "open-session", format: "sqlite", },
          turns: [{
            text: "opencode childneedle response",
            thinking: [],
            modes: [],
            toolCalls: [],
            toolResults: [],
            plans: [],
          },],
          warnings: [],
          redaction: { mode: "strict", secretsRedacted: true, },
        },),
      },
    ];

    const all = searchImportedRows(rows, { query: "childneedle", },);
    expect(all.scope,).toBe("imported",);
    expect(all.total,).toBe(2,);
    const ompOnly = searchImportedRows(rows, { query: "childneedle", source: "omp", },);
    expect(ompOnly.total,).toBe(1,);
    expect(ompOnly.results[0]?.source,).toBe("omp",);
    expect(ompOnly.results[0]?.locatorHash,).toBe("hash-omp",);
    const openOnly = searchImportedRows(rows, { query: "childneedle", source: "opencode", },);
    expect(openOnly.total,).toBe(1,);
    expect(openOnly.results[0]?.source,).toBe("opencode",);
    expect(openOnly.results[0]?.locatorHash,).toBe("hash-open",);
    expect(searchImportedRows(rows, { query: "childneedle", sessionId: "open-session", },).total,).toBe(1,);

    const many = Array.from({ length: 510, }, (_, i,) => ({
      text: `needle cap ${i}`,
      thinking: [],
      modes: [],
      toolCalls: [],
      toolResults: [],
      plans: [],
    }),);

    const huge: ImportedTranscriptRow[] = [{
      source_kind: "omp",
      source_locator_hash: "hash-huge",
      source_session_id: "huge",
      normalized_json: JSON.stringify({
        source: { kind: "omp", locatorHash: "hash-huge", sessionId: "huge", format: "jsonl", },
        turns: many,
        warnings: [],
        redaction: { mode: "strict", secretsRedacted: true, },
      },),
    },];

    const capped = searchImportedRows(huge, { query: "needle", limit: 5, },);
    expect(capped.capped,).toBe(true,);
    expect(capped.total,).toBe(500,);
    expect(capped.results.length,).toBe(5,);
    expect(capped.truncated,).toBe(true,);
  });

  it("merges source and imported results within the requested limit", () => {
    const mk = (scope: "sources" | "imported",) => ({
      scope,
      results: [{
        source: "omp" as const,
        scope,
        locatorHash: `${scope}-hash`,
        turnIndex: 0,
        field: "text" as const,
        excerpt: `${scope} needle`,
      },],
      total: 1,
      limit: 1,
      truncated: false,
      capped: false,
      scannedSessions: 1,
      scannedTurns: 1,
    });

    const merged = mergeSearchResults(mk("sources",), mk("imported",), 1,);
    expect(merged.scope,).toBe("all",);
    expect(merged.results.length,).toBe(1,);
    expect(merged.total,).toBe(2,);
    expect(merged.truncated,).toBe(true,);
  });
});

describe("bounded transcript export", () => {
  it("exports a parent/child group as JSONL with lineage and tool calls", async () => {
    const cfg = cfgFor(root,);
    const result = await exportTranscripts(cfg, {
      source: "omp",
      sessionId: "parent-session",
      format: "jsonl",
      includeChildren: true,
    },);

    expect(result.format,).toBe("jsonl",);
    expect(result.mediaType,).toBe("application/x-ndjson",);
    expect(result.bytes,).toBe(Buffer.byteLength(result.content, "utf8",),);
    expect(result.redaction,).toEqual({ mode: "strict", secretsRedacted: true, },);
    expect(result.truncated,).toBe(false,);
    expect(result.sessions.map((s,) => s.sessionId).sort(),).toEqual(["child-session", "parent-session",],);
    expect(result.lineage,).toMatchObject({
      rootSessionId: "parent-session",
      children: [{ sessionId: "child-session", label: "child-review", forkTrigger: "task", },],
    },);

    expect(result.content,).not.toContain("alice",);
    expect(result.content,).not.toContain("abcdefghijklmnopqrstuvwxyz",);
    expect(result.content,).not.toContain("sk-abcdefgh12345678",);
    expect(result.content,).not.toContain('"locator":',);

    const lines = result.content.trim().split("\n",).map((line,) => JSON.parse(line,));
    const sessionLines = lines.filter((l,) => l.type === "session");
    expect(sessionLines.length,).toBe(2,);
    const parentMeta = sessionLines.find((l,) => l.sessionId === "parent-session");
    expect(parentMeta,).toMatchObject({ type: "session", source: "omp", label: "parent", turnCount: 2, },);
    const childMeta = sessionLines.find((l,) => l.sessionId === "child-session");
    expect(childMeta.parentSessionId,).toBe("parent-session",);
    expect(childMeta.forkTrigger,).toBe("task",);
    expect(childMeta.parentSession,).toContain("REDACTED",);
    const turns = lines.filter((l,) => l.type === "turn");
    const toolTurn = turns.find((l,) => l.sessionId === "parent-session" && l.toolCalls?.length > 0);
    expect(toolTurn.toolCalls[0].name,).toBe("read",);
    expect(toolTurn.toolResults[0].content,).toContain("parentneedle",);
    expect(result.warnings,).toContain("malformed_lines_skipped",);
  });

  it("exports Markdown, excludes children by default, and groups from a child locator", async () => {
    const cfg = cfgFor(root,);
    const md = await exportTranscripts(cfg, {
      source: "omp",
      locator: childPath,
      format: "markdown",
      includeChildren: true,
    },);

    expect(md.format,).toBe("markdown",);
    expect(md.mediaType,).toContain("text/markdown",);
    expect(md.content,).toContain("# Transcript export",);
    expect(md.content,).toContain("## Session parent",);
    expect(md.content,).toContain("## Session child-review",);
    expect(md.content,).toContain("**Tool call** `read`",);
    expect(md.content,).toContain("**Tool result**",);
    expect(md.content,).toContain("- parentSession:",);
    expect(md.content,).toContain("- forkTrigger: task",);
    expect(md.content,).not.toContain("alice",);
    expect(md.content,).not.toContain("abcdefghijklmnopqrstuvwxyz",);
    expect(md.sessions.map((s,) => s.sessionId).sort(),).toEqual(["child-session", "parent-session",],);
    expect(md.lineage.rootSessionId,).toBe("parent-session",);
    expect(md.lineage.parentSession,).toContain("REDACTED",);

    const solo = await exportTranscripts(cfg, { source: "omp", locator: parentPath, },);
    expect(solo.sessions.length,).toBe(1,);
    expect(solo.sessions[0]?.sessionId,).toBe("parent-session",);
    expect(solo.lineage.children.length,).toBe(0,);
    expect(solo.content,).not.toContain("child-session",);
  });

  it("caps export size and rejects sidecars/traversal/symlink locators", async () => {
    const cfg = cfgFor(root,);
    const capped = await exportTranscripts(cfg, {
      source: "omp",
      sessionId: "parent-session",
      format: "jsonl",
      includeChildren: true,
      maxBytes: 1024,
    },);

    expect(capped.truncated,).toBe(true,);
    expect(capped.bytes,).toBeLessThanOrEqual(1024,);
    expect(capped.warnings,).toContain("export_size_limit_reached",);

    await expect(exportTranscripts(cfg, { source: "omp", locator: join(root, "changes.jsonl",), },),)
      .rejects.toThrow(/not a chat session/,);

    await expect(exportTranscripts(cfg, { source: "omp", locator: join(root, "local", "run.log",), },),)
      .rejects.toThrow(/not a chat session/,);

    await expect(exportTranscripts(cfg, { source: "omp", locator: join(root, "summary.md",), },),)
      .rejects.toThrow(/not a chat session/,);

    await expect(exportTranscripts(cfg, { source: "omp", locator: "../outside.jsonl", },),).rejects.toThrow();
    await expect(exportTranscripts(cfg, { source: "omp", locator: join(root, "escape-link.jsonl",), },),)
      .rejects.toThrow();

    await expect(exportTranscripts(cfg, { source: "omp", },),).rejects.toThrow(/locator or sessionId/,);
  });
});
