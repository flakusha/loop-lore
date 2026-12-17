// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { describe, expect, it, } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { ompJsonlAdapter, } from "./adapters/omp-jsonl";
import { openCodeAdapter, } from "./adapters/opencode-sqlite";
import {
  hashContent,
  previewByLocator,
  resolveAllowedTranscriptDb,
  resolveAllowedTranscriptFile,
  TranscriptPathError,
} from "./index";
import { redactText, redactUnknown, } from "./redaction";

function tmpDir(): string {
  const base = join(process.cwd(), ".tmp",);
  mkdirSync(base, { recursive: true, },);
  return mkdtempSync(join(base, "transcripts-",),);
}

describe("transcript confinement", () => {
  it("rejects .. traversal and out-of-root symlink escape", () => {
    const root = tmpDir();
    const outside = tmpDir();
    const outsideFile = join(outside, "x.jsonl",);
    writeFileSync(outsideFile, '{"type":"session"}\n',);
    const link = join(root, "escape.jsonl",);
    symlinkSync(outsideFile, link,);
    expect(() => resolveAllowedTranscriptFile(root, join(root, "..", "notes.jsonl",), 1024,)).toThrow(
      TranscriptPathError,
    );

    expect(() => resolveAllowedTranscriptFile(root, link, 1024,)).toThrow(/outside/,);
    rmSync(root, { recursive: true, force: true, },);
    rmSync(outside, { recursive: true, force: true, },);
  });

  it("rejects secret basenames and allows normal files", () => {
    const root = tmpDir();
    const auth = join(root, "auth.json",);
    writeFileSync(auth, '{"token":"x"}',);
    const ok = join(root, "session.jsonl",);
    writeFileSync(ok, '{"type":"session","id":"s1"}\n',);
    expect(() => resolveAllowedTranscriptFile(root, auth, 1024,)).toThrow(/denied secret/,);
    const resolved = resolveAllowedTranscriptFile(root, ok, 1024,);
    expect(resolved.realPath,).toBe(realpathSync(ok,),);
    rmSync(root, { recursive: true, force: true, },);
  });

  it("allows DB confinement without content size cap", () => {
    const root = tmpDir();
    const db = join(root, "opencode.db",);
    writeFileSync(db, "x".repeat(64,),);
    const resolved = resolveAllowedTranscriptDb(root, db,);
    expect(resolved.sizeBytes,).toBe(64,);
    rmSync(root, { recursive: true, force: true, },);
  });
});

describe("transcript redaction", () => {
  it("redacts secrets and home paths", () => {
    const out = redactText("Bearer abcdefghijklmnop sk-1234567890 /home/flak/secret/file", {
      redactSecrets: true,
      redactAbsoluteHomePaths: true,
    },);

    expect(out,).not.toContain("abcdefghijklmnop",);
    expect(out,).not.toContain("sk-1234567890",);
    expect(out,).not.toContain("/home/flak/secret/file",);
    expect(out,).toContain("[REDACTED]",);
  });

  it("redacts secret-named keys deeply", () => {
    const out = redactUnknown({ token: "secret", nested: { authorization: "Bearer x", ok: "y", }, }, {
      redactSecrets: true,
      redactAbsoluteHomePaths: true,
    },) as Record<string, unknown>;

    expect(out.token,).toBe("[REDACTED]",);
    expect((out.nested as Record<string, unknown>).authorization,).toBe("[REDACTED]",);
    expect((out.nested as Record<string, unknown>).ok,).toBe("y",);
  });
});

describe("omp jsonl adapter", () => {
  it("parses a bounded redacted transcript", async () => {
    const root = tmpDir();
    const file = join(root, "sess.jsonl",);
    const lines = [
      JSON.stringify({ type: "session", id: "s1", cwd: "/home/flak/proj", timestamp: "2026-01-01T00:00:00Z", },),
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: "t1",
        message: { role: "user", content: [{ type: "text", text: "hello /home/flak/proj", },], },
      },),
      JSON.stringify({
        type: "message",
        id: "m2",
        timestamp: "t2",
        message: {
          role: "assistant",
          content: [{ type: "thinking", thinking: "hmm", }, { type: "text", text: "hi", }, {
            type: "toolCall",
            id: "tc1",
            name: "read",
            arguments: { path: "/home/flak/proj/x", token: "sk-1234567890", },
          },],
        },
      },),
      JSON.stringify({
        type: "message",
        id: "m3",
        timestamp: "t3",
        message: {
          role: "toolResult",
          toolCallId: "tc1",
          toolName: "read",
          content: [{ type: "text", text: "Bearer abcdefghijklmnop", },],
        },
      },),
    ];

    writeFileSync(file, lines.join("\n",) + "\n",);
    const refs = await ompJsonlAdapter.listSessions(root, { maxBytes: 1024 * 1024, maxTurns: 200, limit: 10, },);
    expect(refs.length,).toBe(1,);
    const parsed = await ompJsonlAdapter.parseSession(refs[0]!, root, { maxBytes: 1024 * 1024, maxTurns: 200, },);
    expect(parsed.source.sessionId,).toBe("s1",);
    expect(parsed.turns.length,).toBe(2,);
    const assistant = parsed.turns.find((t,) => t.rawType === "assistant");
    expect(assistant?.toolCalls[0]?.name,).toBe("read",);
    expect(assistant?.toolResults[0]?.content,).not.toContain("abcdefghijklmnop",);
    expect(JSON.stringify(assistant?.toolCalls[0]?.arguments,),).not.toContain("sk-1234567890",);
    expect(JSON.stringify(parsed,),).not.toContain("/home/flak/proj",);
    rmSync(root, { recursive: true, force: true, },);
  });
});

describe("opencode sqlite adapter", () => {
  it("lists and parses sessions read-only", async () => {
    const root = tmpDir();
    const dbPath = join(root, "opencode.db",);
    const db = new Database(dbPath,);
    db.exec(
      "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, title TEXT, directory TEXT, time_created TEXT, time_updated TEXT);",
    );

    db.exec(
      "CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, data TEXT, time_created TEXT);",
    );

    db.exec(
      "CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT, PRIMARY KEY(message_id, ordinal));",
    );

    db.query("INSERT INTO session_v2 (id,title,directory,time_created,time_updated) VALUES (?,?,?,?,?)",).run(
      "ses_1",
      "t",
      "/home/flak/proj",
      "1",
      "2",
    );

    db.query("INSERT INTO session_message (id,session_id,type,seq,data,time_created) VALUES (?,?,?,?,?,?)",).run(
      "m1",
      "ses_1",
      "assistant",
      1,
      JSON.stringify({
        role: "assistant",
        content: [{ type: "text", text: "hello", }, {
          type: "tool_call",
          toolCallId: "c1",
          toolName: "bash",
          args: { token: "sk-1234567890", },
        },],
      },),
      "1",
    );

    db.close();

    const refs = await openCodeAdapter.listSessions(root, { maxBytes: 1024 * 1024, maxTurns: 200, limit: 10, },);
    expect(refs.length,).toBe(1,);
    expect(refs[0]?.sessionId,).toBe("ses_1",);
    const parsed = await openCodeAdapter.parseSession(refs[0]!, root, { maxBytes: 1024 * 1024, maxTurns: 200, },);
    expect(parsed.turns[0]?.text,).toContain("hello",);
    expect(JSON.stringify(parsed,),).not.toContain("sk-1234567890",);
    rmSync(root, { recursive: true, force: true, },);
  });
});

describe("previewByLocator", () => {
  it("previews omp locator and redacts content", async () => {
    const root = tmpDir();
    const file = join(root, "sess.jsonl",);
    writeFileSync(
      file,
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: "t1",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "token=ghp_abcdefghijklmnopqrstuvwxyz123456", },],
        },
      },) + "\n",
    );

    const preview = await previewByLocator(
      {
        enabled: true,
        maxBytes: 1024 * 1024,
        maxTurns: 200,
        sources: [{ kind: "omp", enabled: true, roots: [root,], },],
      },
      "omp",
      file,
    );

    expect(preview.turns.length,).toBe(1,);
    expect(JSON.stringify(preview,),).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz123456",);
    expect(hashContent("x",).length,).toBe(64,);
    rmSync(root, { recursive: true, force: true, },);
  });
});
