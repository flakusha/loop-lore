// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { externalToolsSection, } from "../assistant/prompt/sections/external-tools";
import {
  createCtxCallTool,
  createRtkRunTool,
  CTX_CALL,
  CTX_TOOLS,
  ctxCallArgv,
  ctxCallTool,
  DEFAULT_TIMEOUT_MS,
  errorResult,
  EXTERNAL_TOOLS_ENV,
  externalToolsEnabled,
  MAX_EXTERNAL_OUTPUT_BYTES,
  readCappedText,
  RTK_RUN,
  RTK_SUBCOMMANDS,
  rtkRunTool,
  runCtxTool,
  VENDOR_COMMANDS,
} from "./external-tools";
import type { ExternalProcess, ExternalSpawnOptions, } from "./external-tools";
import { runExternal, toResult, } from "./external-tools-spawn";

import { mkdir, mkdtemp, realpath, rm, symlink, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { ExternalToolScope, } from "./tool-scope";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

function stream(text: string,): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.enqueue(new TextEncoder().encode(text,),);
      controller.close();
    },
  },);
}

interface FakeOptions {
  stdout?: string;
  stderr?: string;
  code?: number;
}

function fakeSpawn(result: FakeOptions = {},) {
  let last: ExternalSpawnOptions | undefined;
  let killed = false;
  const spawn = (opts: ExternalSpawnOptions,): ExternalProcess => {
    last = opts;
    return {
      stdout: stream(result.stdout ?? "ok",),
      stderr: stream(result.stderr ?? "",),
      exited: Promise.resolve(result.code ?? 0,),
      kill: () => {
        killed = true;
      },
    };
  };

  return { spawn, calls: () => last, killed: () => killed, };
}

afterEach(() => {
  delete process.env[EXTERNAL_TOOLS_ENV];
},);

describe("external harness tools", () => {
  it("exports the registered definitions and allowlists", () => {
    expect(rtkRunTool.name,).toBe(RTK_RUN,);
    expect(ctxCallTool.name,).toBe(CTX_CALL,);
    expect(RTK_SUBCOMMANDS.has("run",),).toBe(false,);
    expect(CTX_TOOLS.has("ctx_execute",),).toBe(false,);
    expect(externalToolsSection.name,).toBe("externalTools",);
  });

  it("requires an explicit opt-in env flag", () => {
    expect(externalToolsEnabled({},),).toBe(false,);
    expect(externalToolsEnabled({ [EXTERNAL_TOOLS_ENV]: "true", },),).toBe(false,);
    expect(externalToolsEnabled({ [EXTERNAL_TOOLS_ENV]: "1", },),).toBe(true,);
  });

  it("refuses mutating rtk subcommands before spawning", async () => {
    const fake = fakeSpawn();
    const tool = createRtkRunTool({ spawn: fake.spawn, },);
    const result = await tool.handler({ argv: ["run", "rm", "-rf", "/",], },);
    expect(tool.name,).toBe(RTK_RUN,);
    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("not allowed",);
    expect(fake.calls(),).toBeUndefined();
  });

  it("runs read-only rtk commands with scrubbed env", async () => {
    process.env.AUTH_JWT_SECRET = "must-not-leak";
    const fake = fakeSpawn({ stdout: "src/a.ts\n", },);
    const tool = createRtkRunTool({ spawn: fake.spawn, cwd: "/repo", },);
    const result = await tool.handler({ argv: ["rg", "needle", "src",], },);
    expect(result.isError,).toBeUndefined();
    expect(result.content,).toBe("src/a.ts\n",);
    expect(fake.calls()?.cmd,).toEqual(["rtk", "rg", "needle", "src",],);
    expect(fake.calls()?.cwd,).toBe("/repo",);
    expect(fake.calls()?.env.AUTH_JWT_SECRET,).toBeUndefined();
    delete process.env.AUTH_JWT_SECRET;
  });

  it("builds the lean-ctx call argv and caps oversized output", async () => {
    const fake = fakeSpawn({ stdout: "x".repeat(MAX_EXTERNAL_OUTPUT_BYTES + 100,), },);
    const tool = createCtxCallTool({ spawn: fake.spawn, cwd: "/repo", },);
    const result = await tool.handler({
      tool: "ctx_read",
      args: { path: "src/a.ts", mode: "anchored", },
    },);

    expect(tool.name,).toBe(CTX_CALL,);
    expect(result.content.length,).toBe(MAX_EXTERNAL_OUTPUT_BYTES,);
    expect(result.metadata?.truncated,).toBe(true,);
    expect(fake.calls()?.cmd,).toEqual([
      "lean-ctx",
      "call",
      "ctx_read",
      "--project-root",
      "/repo",
      "--json",
      JSON.stringify({ path: "src/a.ts", mode: "anchored", },),
    ],);
  });

  it("stops at the output cap and cancels the rest of the child stream", async () => {
    const chunk = new TextEncoder().encode("x".repeat(65_536,),);
    let produced = 0;
    let cancelled = false;
    const spawn = (_opts: ExternalSpawnOptions,): ExternalProcess => ({
      stdout: new ReadableStream<Uint8Array>({
        pull(controller,) {
          if (produced >= 64) {
            controller.close();
            return;
          }

          produced++;
          controller.enqueue(chunk,);
        },
        cancel() {
          cancelled = true;
        },
      },),
      stderr: stream("",),
      exited: Promise.resolve(0,),
      kill: () => {},
    });

    const tool = createCtxCallTool({ spawn, cwd: "/repo", },);
    const result = await tool.handler({ tool: "ctx_read", args: { path: "src/a.ts", }, },);

    expect(result.content.length,).toBe(MAX_EXTERNAL_OUTPUT_BYTES,);
    expect(result.metadata?.truncated,).toBe(true,);
    expect(cancelled,).toBe(true,);
    expect(produced,).toBeLessThan(8,);
  });

  it("keeps under-cap output unchanged", async () => {
    const fake = fakeSpawn({ stdout: "héllo ✓\n", },);
    const tool = createCtxCallTool({ spawn: fake.spawn, cwd: "/repo", },);
    const result = await tool.handler({ tool: "ctx_read", args: { path: "src/a.ts", }, },);

    expect(result.content,).toBe("héllo ✓\n",);
    expect(result.metadata?.truncated,).toBe(false,);
  });

  it("cuts at a character boundary so the cap leaves no half surrogate", async () => {
    const fake = fakeSpawn({ stdout: "a".repeat(MAX_EXTERNAL_OUTPUT_BYTES - 1,) + "😀tail", },);
    const tool = createCtxCallTool({ spawn: fake.spawn, cwd: "/repo", },);
    const result = await tool.handler({ tool: "ctx_read", args: { path: "src/a.ts", }, },);

    expect(result.metadata?.truncated,).toBe(true,);
    const content = result.content;
    expect(content.length,).toBe(MAX_EXTERNAL_OUTPUT_BYTES - 1,);
    expect(content.includes("\uFFFD",),).toBe(false,);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(content,),).toBe(false,);
    expect(/[\uDC00-\uDFFF](?![\uD800-\uDBFF])/.test(content,),).toBe(false,);
  });

  it("reads a child stream up to an explicit limit and reports truncation", async () => {
    const read = await readCappedText(stream("hello world",), 5,);

    expect(read.text,).toBe("hello",);
    expect(read.truncated,).toBe(true,);
  });

  it("does not report truncation when the output is exactly the limit", async () => {
    const read = await readCappedText(stream("hello",), 5,);

    expect(read.text,).toBe("hello",);
    expect(read.truncated,).toBe(false,);
  });

  it("rejects unlisted lean-ctx tools and non-object args", async () => {
    const fake = fakeSpawn();
    const tool = createCtxCallTool({ spawn: fake.spawn, },);
    const badTool = await tool.handler({ tool: "ctx_execute", args: {}, },);
    const badArgs = await tool.handler({ tool: "ctx_read", args: ["src/a.ts",], },);
    expect(badTool.isError,).toBe(true,);
    expect(badArgs.isError,).toBe(true,);
    expect(fake.calls(),).toBeUndefined();
  });

  it("kills a running child when the execution context signal aborts", async () => {
    const exited = Promise.withResolvers<number>();
    let killed = false;
    const spawn = (_opts: ExternalSpawnOptions,): ExternalProcess => ({
      stdout: stream("partial",),
      stderr: stream("",),
      exited: exited.promise,
      kill: () => {
        killed = true;
        exited.resolve(137,);
      },
    });

    const controller = new AbortController();
    const tool = createRtkRunTool({ spawn, timeoutMs: 60_000, },);
    const resultPromise = tool.handler({ argv: ["status",], }, {
      db: {} as never,
      actorId: "actor",
      chatId: "chat",
      signal: controller.signal,
    },);

    controller.abort();
    const result = await resultPromise;

    expect(killed,).toBe(true,);
    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("aborted",);
  });

  it("truncates an oversized stream without buffering it all", async () => {
    const CHUNK = "y".repeat(8 * 1024,);
    let enqueued = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller,) {
        controller.enqueue(new TextEncoder().encode(CHUNK,),);
        enqueued += CHUNK.length;
      },
      cancel() {
        cancelled = true;
      },
    },);

    const spawn = (_opts: ExternalSpawnOptions,): ExternalProcess => ({
      stdout: endless,
      stderr: stream("",),
      exited: Promise.resolve(0,),
      kill: () => {},
    });

    const tool = createCtxCallTool({ spawn, cwd: "/repo", },);
    const result = await tool.handler({ tool: "ctx_read", args: { path: "src/a.ts", }, },);

    expect(result.content.length,).toBe(MAX_EXTERNAL_OUTPUT_BYTES,);
    expect(result.metadata?.truncated,).toBe(true,);
    expect(cancelled,).toBe(true,);
    // Only a few chunks past the ceiling were ever pulled from the child;
    // an unbounded stream can never be fully buffered.
    expect(enqueued,).toBeLessThan(MAX_EXTERNAL_OUTPUT_BYTES * 2,);
  });

  it("resolves on timeout even when the child ignores SIGTERM", async () => {
    const signals: string[] = [];
    const exited = Promise.withResolvers<number>();
    const spawn = (_opts: ExternalSpawnOptions,): ExternalProcess => ({
      stdout: stream("partial",),
      stderr: stream("",),
      exited: exited.promise,
      kill: (signal = "SIGTERM",) => {
        signals.push(signal,);
        if (signal === "SIGKILL") { exited.resolve(-9,); }
      },
    });

    const tool = createRtkRunTool({ spawn, timeoutMs: 60, },);
    const result = await tool.handler({ argv: ["status",], },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("timed out",);
    expect(signals[0],).toBe("SIGTERM",);
    expect(signals,).toContain("SIGKILL",);
  });

  it("preserves partial stdout when a child times out", async () => {
    let killed = false;
    const spawn = (_opts: ExternalSpawnOptions,): ExternalProcess => {
      const proc = Bun.spawn([
        "bun",
        "-e",
        "process.stdout.write('MARKER-before-timeout'); await Bun.sleep(5000);",
      ], {
        stdout: "pipe",
        stderr: "pipe",
        stdin: "ignore",
      },);

      return {
        stdout: proc.stdout as ReadableStream<Uint8Array>,
        stderr: proc.stderr as ReadableStream<Uint8Array>,
        exited: proc.exited,
        kill: () => {
          killed = true;
          proc.kill();
        },
      };
    };

    const tool = createRtkRunTool({ spawn, timeoutMs: 100, },);
    const result = await tool.handler({ argv: ["read", "file.txt",], },);

    expect(killed,).toBe(true,);
    expect(result.isError,).toBe(true,);
    const parsed = JSON.parse(result.content,) as { error: string; stdout: string; stderr: string };
    expect(parsed.error,).toContain("timed out",);
    expect(parsed.stdout,).toBe("MARKER-before-timeout",);
    expect(parsed.stderr,).toBe("",);
    expect(result.metadata?.truncated,).toBe(false,);
  });
});

describe("shared external tool seams", () => {
  it("exposes the shared timeout and argv-only builder", () => {
    expect(DEFAULT_TIMEOUT_MS,).toBe(20_000,);
    expect(ctxCallArgv("ctx_execute", "{}", "/repo",),).toEqual([
      "lean-ctx",
      "call",
      "ctx_execute",
      "--project-root",
      "/repo",
      "--json",
      "{}",
    ],);
  });

  it("builds a structured error result without throwing", () => {
    const result = errorResult("boom",);
    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("boom",);
  });

  it("routes one lean-ctx tool through the shared spawn seam", async () => {
    const fake = fakeSpawn({ stdout: "ok", },);
    const result = await runCtxTool(
      "ctx_read",
      { path: "src/a.ts", },
      { spawn: fake.spawn, cwd: "/repo", },
    );

    expect(result.isError,).toBeUndefined();
    expect(result.content,).toBe("ok",);
    expect(fake.calls()?.cmd,).toEqual(
      ctxCallArgv("ctx_read", JSON.stringify({ path: "src/a.ts", },), "/repo",),
    );
  });
});

describe("scoped external tool children", () => {
  it("uses the caller cwd/env and hides server-only variables", async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-tool-scope-",),);
    process.env.SERVER_ONLY_SECRET = "server-only";
    process.env.AUTH_JWT_SECRET = "server-jwt";
    try {
      const fake = fakeSpawn({ stdout: "ok", },);
      const tool = createRtkRunTool({ spawn: fake.spawn, },);
      const scope: ExternalToolScope = {
        cwd: root,
        root,
        env: { SCOPED_VAR: "visible", },
      };

      const result = await tool.handler({ argv: ["status",], }, { scope, } as never,);

      expect(result.isError,).toBeUndefined();
      expect(fake.calls()?.cwd,).toBe(root,);
      expect(fake.calls()?.env.SCOPED_VAR,).toBe("visible",);
      expect(fake.calls()?.env.SERVER_ONLY_SECRET,).toBeUndefined();
      expect(fake.calls()?.env.AUTH_JWT_SECRET,).toBeUndefined();
    } finally {
      delete process.env.SERVER_ONLY_SECRET;
      delete process.env.AUTH_JWT_SECRET;
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("refuses a cwd outside the caller root before spawning", async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-tool-root-",),);
    const other = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-tool-other-",),);
    try {
      const fake = fakeSpawn();
      const tool = createRtkRunTool({ spawn: fake.spawn, cwd: other, },);
      const scope: ExternalToolScope = { cwd: other, root, env: {}, };
      const result = await tool.handler({ argv: ["status",], }, { scope, } as never,);

      expect(result.isError,).toBe(true,);
      expect(result.content,).toContain("outside the caller",);
      expect(result.content,).toContain("allowed root",);
      expect(fake.calls(),).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true, },);
      await rm(other, { recursive: true, force: true, },);
    }
  });

  it("spawns in the resolved cwd, not the pre-check symlink", async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-tool-link-",),);
    try {
      const real = join(root, "real",);
      await mkdir(real,);
      const link = join(root, "link",);
      await symlink(real, link,);
      const fake = fakeSpawn();
      const tool = createRtkRunTool({ spawn: fake.spawn, },);
      const scope: ExternalToolScope = { cwd: link, root, env: {}, };
      const result = await tool.handler({ argv: ["status",], }, { scope, } as never,);

      expect(result.isError,).toBeUndefined();
      expect(fake.calls()?.cwd,).toBe(await realpath(real,),);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  it("allows a cwd in an explicitly shared worktree root", async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-tool-private-",),);
    const shared = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-tool-shared-",),);
    try {
      const fake = fakeSpawn();
      const tool = createRtkRunTool({ spawn: fake.spawn, },);
      const scope: ExternalToolScope = { cwd: shared, root, env: {}, sharedRoot: shared, };
      const result = await tool.handler({ argv: ["status",], }, { scope, } as never,);

      expect(result.isError,).toBeUndefined();
      expect(fake.calls()?.cwd,).toBe(shared,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
      await rm(shared, { recursive: true, force: true, },);
    }
  });

  it("scopes the lean-ctx call path too", async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-tool-ctx-",),);
    try {
      const fake = fakeSpawn({ stdout: "ok", },);
      const tool = createCtxCallTool({ spawn: fake.spawn, },);
      const scope: ExternalToolScope = { cwd: root, root, env: { SCOPED_VAR: "visible", }, };
      const result = await tool.handler(
        { tool: "ctx_read", args: { path: "src/a.ts", }, },
        { scope, } as never,
      );

      expect(result.isError,).toBeUndefined();
      expect(fake.calls()?.cmd,).toContain(root,);
      expect(fake.calls()?.env.SCOPED_VAR,).toBe("visible",);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });
});

describe("VENDOR_COMMANDS", () => {
  it("pins the vendored binary names", () => {
    expect(VENDOR_COMMANDS.rtk,).toBe("rtk",);
    expect(VENDOR_COMMANDS.leanCtx,).toBe("lean-ctx",);
  });

  it("ctxCallArgv invokes the pinned lean-ctx binary", () => {
    expect(ctxCallArgv("ctx_read", "{}", "/tmp",)[0],).toBe(VENDOR_COMMANDS.leanCtx,);
  });
});

describe("spawn module", () => {
  it("shapes timeout/abort runs as structured errors", () => {
    const result = toResult("rtk", {
      code: -1,
      stdout: "partial",
      stderr: "",
      truncated: false,
      errorMessage: "external tool timed out after 20ms",
    },);

    expect(result.isError,).toBe(true,);
    const parsed = JSON.parse(result.content,) as { error: string; stdout: string };
    expect(parsed.error,).toContain("timed out",);
    expect(parsed.stdout,).toBe("partial",);
    expect(result.metadata,).toMatchObject({ tool: "rtk", truncated: false, },);
  });

  it("shapes nonzero exits as errors without throwing", () => {
    const result = toResult("rtk", { code: 3, stdout: "", stderr: "nope", truncated: false, },);
    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("exited 3",);
  });

  it("redacts credential remotes from subprocess stderr in error results", () => {
    const cred = "fatal: unable to access 'https://user:hunter2@github.com/o/r.git?token=abc': failed";

    const exited = toResult("rtk", { code: 3, stdout: "", stderr: cred, truncated: false, },);
    expect(exited.content,).toContain("https://github.com/o/r.git",);
    expect(exited.content,).not.toContain("hunter2",);
    expect(exited.content,).not.toContain("token=abc",);

    const timedOut = toResult("rtk", {
      code: -1,
      stdout: "",
      stderr: cred,
      truncated: false,
      errorMessage: `external tool timed out: ${cred}`,
    },);

    expect(timedOut.content,).not.toContain("hunter2",);
    expect(timedOut.content,).toContain("https://github.com/o/r.git",);
  });

  it("passes clean runs through with byte metadata", () => {
    const result = toResult("rtk", { code: 0, stdout: "hi", stderr: "", truncated: false, },);
    expect(result.isError,).toBeUndefined();
    expect(result.content,).toBe("hi",);
    expect(result.metadata,).toMatchObject({ tool: "rtk", bytes: 2, truncated: false, },);
  });

  it("runs argv through the injected spawn seam", async () => {
    const fake = fakeSpawn({ stdout: "ok", },);
    const result = toResult("rtk", await runExternal(["rtk", "status",], { spawn: fake.spawn, cwd: "/repo", },),);
    expect(result.isError,).toBeUndefined();
    expect(result.content,).toBe("ok",);
    expect(fake.calls()?.cmd,).toEqual(["rtk", "status",],);
    expect(fake.calls()?.cwd,).toBe("/repo",);
  });
});
