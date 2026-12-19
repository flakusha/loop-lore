// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { describe, expect, it, } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { HARNESS_TRANSCRIPT_SOURCE_KINDS, } from "../../../../packages/core/src/config/schema/harness";
import { HARNESS_TRANSCRIPT_MAX_BYTES_CEILING, } from "../../../../packages/core/src/config/sections/harness";
import {
  getHarnessTranscriptsSettings,
  initHarnessTranscriptsSettings,
  resetHarnessTranscriptsSettings,
} from "../admin-settings";
import { ompJsonlAdapter, } from "./adapters/omp-jsonl";
import { openCodeAdapter, } from "./adapters/opencode-sqlite";
import {
  agyAdapter,
  aiderAdapter,
  ampAdapter,
  claudeCodeAdapter,
  clineAdapter,
  codexAdapter,
  cursorAdapter,
  geminiCliAdapter,
  genericJsonlAdapter,
  genericTextAdapter,
  gooseAdapter,
  hermesAdapter,
  kiroAdapter,
  openclawAdapter,
} from "./adapters/stubs";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_JSON_DEPTH,
  DEFAULT_MAX_LINE_BYTES,
  DEFAULT_MAX_TURNS,
  HARD_MAX_BYTES,
} from "./confinement";
import {
  clampLimits,
  enabledTranscriptSources,
  getTranscriptAdapter,
  hashContent,
  hashLocator,
  listSessionsForSource,
  normalizedTranscriptHash,
  previewByLocator,
  previewTranscript,
  requireEnabledSource,
  resolveAllowedRoot,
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

  it("merges parts and maps tool results from the DB", async () => {
    const dbRoot = tmpDir();
    const dbPath = join(dbRoot, "opencode.db",);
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
      "ses_2",
      "t",
      "/home/flak/proj",
      "1",
      "2",
    );

    const insertMsg = (id: string, type: string, seq: number, data: unknown, ts: string,) =>
      db.query("INSERT INTO session_message (id,session_id,type,seq,data,time_created) VALUES (?,?,?,?,?,?)",).run(
        id,
        "ses_2",
        type,
        seq,
        JSON.stringify(data,),
        ts,
      );

    insertMsg("m1", "assistant", 1, { role: "assistant", }, "1",);
    insertMsg("m2", "user", 2, {
      content: [
        { type: "tool-invocation", toolCallId: "c2", toolName: "read", args: { a: 1, }, },
        "bare string part",
        { type: "weird", text: "fallback text", },
      ],
    }, "2",);

    const part = (ordinal: number, data: unknown,) =>
      db.query("INSERT INTO session_part (message_id,session_id,ordinal,type,data) VALUES (?,?,?,?,?)",).run(
        "m1",
        "ses_2",
        ordinal,
        "part",
        JSON.stringify(data,),
      );

    part(1, { type: "text", text: "part text", },);
    part(2, { type: "reasoning", text: "think", },);
    part(3, {
      type: "tool-result",
      toolCallId: "c1",
      toolName: "bash",
      isError: true,
      result: { token: "sk-1234567890", },
    },);

    db.query("INSERT INTO session_part (message_id,session_id,ordinal,type,data) VALUES (?,?,?,?,?)",).run(
      "m1",
      "ses_2",
      4,
      "raw",
      JSON.stringify("plain string part",),
    );

    db.query("INSERT INTO session_part (message_id,session_id,ordinal,type,data) VALUES (?,?,?,?,?)",).run(
      "m1",
      "ses_2",
      5,
      "junk",
      "not json",
    );

    db.close();

    const refs = await openCodeAdapter.listSessions(dbRoot, { maxBytes: 1024 * 1024, maxTurns: 200, limit: 10, },);
    expect(refs.length,).toBe(1,);
    const parsed = await openCodeAdapter.parseSession(refs[0]!, dbRoot, { maxBytes: 1024 * 1024, maxTurns: 200, },);
    expect(parsed.turns[0]?.text,).toContain("part text",);
    expect(parsed.turns[0]?.thinking,).toContain("think",);
    expect(parsed.turns[0]?.toolResults[0]?.status,).toBe("failed",);
    expect(parsed.turns[1]?.toolCalls[0]?.name,).toBe("read",);
    expect(parsed.turns[1]?.text,).toContain("fallback text",);
    expect(JSON.stringify(parsed,),).not.toContain("sk-1234567890",);

    const limited = await openCodeAdapter.parseSession(refs[0]!, dbRoot, { maxBytes: 1024 * 1024, maxTurns: 1, },);
    expect(limited.warnings,).toContain("turn_limit_reached",);
    rmSync(dbRoot, { recursive: true, force: true, },);
  });

  it("reports a DB without a message table and detects empty roots as false", async () => {
    const dbRoot = tmpDir();
    expect(await openCodeAdapter.detect(dbRoot,),).toBe(false,);
    const dbPath = join(dbRoot, "opencode.db",);
    const db = new Database(dbPath,);
    db.exec(
      "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, title TEXT, directory TEXT, time_created TEXT, time_updated TEXT);",
    );

    db.query("INSERT INTO session_v2 (id,title,directory,time_created,time_updated) VALUES (?,?,?,?,?)",).run(
      "ses_x",
      "t",
      "/home/flak/p",
      "1",
      "2",
    );

    db.close();

    const refs = await openCodeAdapter.listSessions(dbRoot, { maxBytes: 1024 * 1024, maxTurns: 200, limit: 10, },);
    expect(refs.length,).toBe(1,);
    const parsed = await openCodeAdapter.parseSession(refs[0]!, dbRoot, { maxBytes: 1024 * 1024, maxTurns: 200, },);
    expect(parsed.warnings,).toContain("no_message_table",);
    expect(parsed.turns.length,).toBe(0,);
    rmSync(dbRoot, { recursive: true, force: true, },);
  });

  it("falls back to the legacy JSON layout", async () => {
    const legacyRoot = tmpDir();
    const sessionDir = join(legacyRoot, "storage", "session", "proj1",);
    mkdirSync(sessionDir, { recursive: true, },);
    writeFileSync(
      join(sessionDir, "ses_legacy.json",),
      JSON.stringify({ id: "ses_legacy", directory: "/home/flak/proj", time: { created: 1, updated: 2, }, },),
    );

    expect(await openCodeAdapter.detect(legacyRoot,),).toBe(true,);
    const refs = await openCodeAdapter.listSessions(legacyRoot, { maxBytes: 1024 * 1024, maxTurns: 200, limit: 10, },);
    expect(refs.length,).toBe(1,);
    expect(refs[0]?.format,).toBe("json",);
    const parsed = await openCodeAdapter.parseSession(refs[0]!, legacyRoot, { maxBytes: 1024 * 1024, maxTurns: 200, },);
    expect(parsed.warnings,).toContain("legacy_session_metadata_only",);
    expect(parsed.source.sessionId,).toBe("ses_legacy",);
    expect(JSON.stringify(parsed,),).not.toContain("/home/flak/proj",);
    rmSync(legacyRoot, { recursive: true, force: true, },);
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

const LIMITS = { maxBytes: 1024 * 1024, maxTurns: 200, };

function cfgFor(root: string,) {
  return {
    enabled: true,
    maxBytes: 1024 * 1024,
    maxTurns: 200,
    sources: [{ kind: "omp", enabled: true, roots: [root,], }, { kind: "codex", enabled: false, roots: [], },],
  };
}

describe("transcript confinement limits", () => {
  it("clamps requested limits to the hard bounds", () => {
    expect(clampLimits({},),).toEqual({ maxBytes: DEFAULT_MAX_BYTES, maxTurns: DEFAULT_MAX_TURNS, },);
    expect(clampLimits({ maxBytes: HARD_MAX_BYTES * 2, maxTurns: 10_000, },),)
      .toEqual({ maxBytes: HARD_MAX_BYTES, maxTurns: 10_000, },);

    expect(clampLimits({ maxBytes: 0, maxTurns: -5, },),).toEqual({ maxBytes: 1, maxTurns: 1, },);
    expect(DEFAULT_MAX_BYTES,).toBeLessThanOrEqual(HARD_MAX_BYTES,);
    expect(DEFAULT_MAX_LINE_BYTES,).toBeGreaterThan(0,);
    expect(DEFAULT_MAX_JSON_DEPTH,).toBeGreaterThan(0,);
  });

  it("hashes locators deterministically per kind and path", () => {
    const a = hashLocator("omp", "/x/y.jsonl",);
    expect(a,).toMatch(/^[0-9a-f]{64}$/,);
    expect(hashLocator("omp", "/x/y.jsonl",),).toBe(a,);
    expect(hashLocator("opencode", "/x/y.jsonl",),).not.toBe(a,);
    expect(hashLocator("omp", "/x/z.jsonl",),).not.toBe(a,);
  });

  it("resolves only real, absolute, non-traversing directory roots", () => {
    const root = tmpDir();
    expect(resolveAllowedRoot(root,),).toBe(realpathSync(root,),);
    expect(() => resolveAllowedRoot("relative/dir",)).toThrow(TranscriptPathError,);
    expect(() => resolveAllowedRoot(`${root}/a/../b`,)).toThrow(TranscriptPathError,);
    expect(() => resolveAllowedRoot(join(root, "missing",),)).toThrow(TranscriptPathError,);
    const file = join(root, "f.txt",);
    writeFileSync(file, "x",);
    expect(() => resolveAllowedRoot(file,)).toThrow(TranscriptPathError,);
    rmSync(root, { recursive: true, force: true, },);
  });
});

describe("transcript registry", () => {
  it("exposes one adapter per configured source kind", () => {
    expect(HARNESS_TRANSCRIPT_MAX_BYTES_CEILING,).toBe(HARD_MAX_BYTES,);
    for (const kind of HARNESS_TRANSCRIPT_SOURCE_KINDS) {
      expect(getTranscriptAdapter(kind,)?.kind, kind,).toBe(kind,);
    }
  });

  it("enables only master- and source-level enabled sources", () => {
    const cfg = cfgFor("/r",);
    expect(enabledTranscriptSources(cfg,),).toEqual([{ kind: "omp", roots: ["/r",], },],);
    expect(enabledTranscriptSources(undefined,),).toEqual([],);
    expect(enabledTranscriptSources({ ...cfg, enabled: false, },),).toEqual([],);
  });

  it("enforces enabled sources when resolving limits", () => {
    const cfg = cfgFor("/r",);
    expect(() => requireEnabledSource(undefined, "omp",)).toThrow("disabled",);
    expect(() => requireEnabledSource(cfg, "codex",)).toThrow("not enabled",);
    expect(requireEnabledSource(cfg, "omp",),).toMatchObject({
      kind: "omp",
      roots: ["/r",],
      maxBytes: 1024 * 1024,
      maxTurns: 200,
    },);
  });

  it("lists, previews and hashes an omp session through the registry", async () => {
    const root = tmpDir();
    const file = join(root, "sess.jsonl",);
    writeFileSync(
      file,
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: "t1",
        message: { role: "assistant", content: [{ type: "text", text: "hello", },], },
      },) + "\n",
    );

    const cfg = cfgFor(root,);
    const refs = await listSessionsForSource(cfg, "omp", { limit: 5, },);
    expect(refs.length,).toBe(1,);
    const preview = await previewTranscript(cfg, "omp", refs[0]!,);
    expect(preview.turns[0]?.text,).toContain("hello",);
    const hashed = normalizedTranscriptHash(preview,);
    expect(hashed,).toBe(normalizedTranscriptHash(preview,),);
    expect(hashed,).not.toBe(normalizedTranscriptHash({ ...preview, turns: [], },),);
    await expect(previewTranscript(cfg, "omp", { ...refs[0]!, locator: join(root, "missing.jsonl",), },),)
      .rejects.toThrow();

    rmSync(root, { recursive: true, force: true, },);
  });
});

describe("stub adapters", () => {
  it("never detect and list nothing for detect-only sources", async () => {
    const root = tmpDir();
    const detectOnly = [
      clineAdapter,
      openclawAdapter,
      claudeCodeAdapter,
      codexAdapter,
      geminiCliAdapter,
      gooseAdapter,
      cursorAdapter,
      kiroAdapter,
      hermesAdapter,
      ampAdapter,
      genericJsonlAdapter,
      genericTextAdapter,
    ];

    for (const adapter of detectOnly) {
      expect(await adapter.detect(root,), adapter.kind,).toBe(false,);
      expect(await adapter.listSessions(root, { ...LIMITS, limit: 10, },), adapter.kind,).toEqual([],);
    }

    rmSync(root, { recursive: true, force: true, },);
  });

  it("parses only a confined locator and reports mvp warnings", async () => {
    const root = tmpDir();
    const file = join(root, "history.md",);
    writeFileSync(file, "# hi\n",);
    const parsed = await genericTextAdapter.parseSession(
      { kind: "generic_text", locator: file, locatorHash: "h", format: "markdown", },
      root,
      LIMITS,
    );

    expect(parsed.turns,).toEqual([],);
    expect(parsed.warnings[0],).toContain("parse_not_implemented_mvp",);
    expect(parsed.redaction,).toEqual({ mode: "strict", secretsRedacted: true, },);
    await expect(
      genericTextAdapter.parseSession(
        { kind: "generic_text", locator: join(root, "missing.md",), locatorHash: "h", format: "markdown", },
        root,
        LIMITS,
      ),
    ).rejects.toThrow();

    rmSync(root, { recursive: true, force: true, },);
  });

  it("detects and lists agy and aider sources", async () => {
    const root = tmpDir();
    expect(await agyAdapter.detect(root,),).toBe(false,);
    expect(await agyAdapter.detect(join(root, "missing",),),).toBe(false,);
    writeFileSync(join(root, "conversation_summaries.db",), "",);
    expect(await agyAdapter.detect(root,),).toBe(true,);
    const agyRefs = await agyAdapter.listSessions(root, { ...LIMITS, limit: 10, },);
    expect(agyRefs.length,).toBe(1,);
    expect(agyRefs[0]?.format,).toBe("protobuf-sqlite",);

    expect(await aiderAdapter.detect(root,),).toBe(false,);
    writeFileSync(join(root, ".aider.chat.history.md",), "# log\n",);
    expect(await aiderAdapter.detect(root,),).toBe(true,);
    const aiderRefs = await aiderAdapter.listSessions(root, { ...LIMITS, limit: 10, },);
    expect(aiderRefs.length,).toBe(1,);
    expect(aiderRefs[0]?.format,).toBe("markdown",);
    rmSync(root, { recursive: true, force: true, },);
  });
});

describe("transcript settings holder", () => {
  it("stores and resets the file-layer config", () => {
    resetHarnessTranscriptsSettings();
    expect(getHarnessTranscriptsSettings(),).toBeUndefined();
    initHarnessTranscriptsSettings({
      enabled: true,
      maxBytes: 1024,
      maxTurns: 5,
      redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
      sources: [],
    },);

    expect(getHarnessTranscriptsSettings()?.enabled,).toBe(true,);
    resetHarnessTranscriptsSettings();
    expect(getHarnessTranscriptsSettings(),).toBeUndefined();
  });
});
