// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the opt-in web_search/sandbox_run harness tools: the
 * LOOP_LORE_EXTERNAL_TOOLS gate, the role gate (web_search read-only,
 * sandbox_run write-gated), the delegation to the configured MCP server and
 * the structured failure result.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { mkdtemp, rm, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { externalToolsSection, } from "../assistant/prompt/sections/external-tools";
import type { AssembleContext, } from "../assistant/prompt/types";
import type { McpServerEntry, } from "../config/schema";
import {
  EXTERNAL_TOOLS_ENV,
  type ExternalProcess,
  type ExternalSpawnOptions,
} from "./external-tools";
import {
  catalogLines,
  filterRegistry,
  schemaFor,
  subagentSubset,
  TOOL_REGISTRY,
} from "./tool-registry";
import {
  createSandboxRunTool,
  createWebSearchTool,
  optInExternalTools,
  SANDBOX_CTX_TOOL,
  SANDBOX_RUN,
  sandboxRunTool,
  WEB_SEARCH,
  webSearchTool,
} from "./web-tools";

/** A fake stdio MCP server: initialize, tools/list, tools/call. */
const FAKE_MCP_SERVER = `
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  let index = buffer.indexOf("\\n");
  while (index >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim()) { handle(JSON.parse(line)); }
    index = buffer.indexOf("\\n");
  }
});
function send(message) {
  process.stdout.write(JSON.stringify(message) + "\\n");
}
function handle(message) {
  const id = message.id;
  const method = message.method;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-mcp", version: "0.0.1" },
      },
    });
    return;
  }
  if (method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: { tools: [{ name: "web_search", description: "fake", inputSchema: { type: "object" } }] },
    });
    return;
  }
  if (method === "tools/call") {
    const query = message.params?.arguments?.query ?? "";
    if (query === "__env__") {
      const text = "serverSecret=" + (process.env.SERVER_ONLY_SECRET ?? "unset") +
        ",configured=" + (process.env.CONFIGURED_SEARCH_VAR ?? "unset");
      send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
      return;
    }
    send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "search:" + query }] } });
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unknown " + method } });
  }
}
`;

/** Reports the child process cwd so the transport option is observable. */
const CWD_MCP_SERVER = `
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk.toString();
  let i = buf.indexOf("\\n");
  while (i >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (line.trim()) { handle(JSON.parse(line)); }
    i = buf.indexOf("\\n");
  }
});
function send(m) { process.stdout.write(JSON.stringify(m) + "\\n"); }
function handle(m) {
  if (m.method === "initialize") { send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "cwd-mcp", version: "0.0.1" } } }); return; }
  if (m.method === "tools/list") { send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "web_search", description: "cwd", inputSchema: { type: "object" } }] } }); return; }
  if (m.method === "tools/call") { send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "cwd:" + process.cwd() }] } }); return; }
  if (m.id !== undefined) { send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "unknown " + m.method } }); }
}
`;

function promptCtx(): AssembleContext {
  return { params: {}, } as unknown as AssembleContext;
}

function stream(text: string,): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.enqueue(new TextEncoder().encode(text,),);
      controller.close();
    },
  },);
}

function fakeSpawn(stdout: string,) {
  let last: ExternalSpawnOptions | undefined;
  const spawn = (opts: ExternalSpawnOptions,): ExternalProcess => {
    last = opts;
    return {
      stdout: stream(stdout,),
      stderr: stream("",),
      exited: Promise.resolve(0,),
      kill: () => {},
    };
  };

  return { spawn, calls: () => last, };
}

afterEach(() => {
  delete process.env[EXTERNAL_TOOLS_ENV];
},);

describe("opt-in gate", () => {
  test("no external tool registers without the flag", () => {
    expect(optInExternalTools({},),).toEqual([],);
    expect(optInExternalTools({ [EXTERNAL_TOOLS_ENV]: "true", },),).toEqual([],);
  });

  test("all six external tools register with the flag on", () => {
    const names = optInExternalTools({ [EXTERNAL_TOOLS_ENV]: "1", },).map((tool,) => tool.name);
    expect(names,).toEqual([
      "rtk_run",
      "ctx_call",
      "web_search",
      "sandbox_run",
      "ast_grep_search",
      "ast_grep_rewrite",
    ],);
  });
});

describe("prompt surface", () => {
  test("the catalog section stays disabled without the flag", () => {
    delete process.env[EXTERNAL_TOOLS_ENV];
    expect(externalToolsSection.enabled(promptCtx(),),).toBe(false,);
  });

  test("the catalog names both tools and the opt-in posture", async () => {
    process.env[EXTERNAL_TOOLS_ENV] = "1";
    const out = await externalToolsSection.build(promptCtx(),);
    const content = out[0]?.content as string;
    expect(content,).toContain("web_search",);
    expect(content,).toContain("sandbox_run",);
    expect(content,).toContain("ast_grep_search",);
    expect(content,).toContain("ast_grep_rewrite",);
    expect(content,).toContain("LOOP_LORE_EXTERNAL_TOOLS=1",);
  });
});

describe("role gate", () => {
  test("web_search is read-only; sandbox_run needs an explicit write grant", () => {
    const inherited = subagentSubset(false,).map((entry,) => entry.name);
    expect(inherited,).toContain(WEB_SEARCH,);
    expect(inherited,).not.toContain(SANDBOX_RUN,);
    expect(inherited,).toContain("ast_grep_search",);
    expect(inherited,).not.toContain("ast_grep_rewrite",);

    const granted = subagentSubset(true,).map((entry,) => entry.name);
    expect(granted,).toContain(SANDBOX_RUN,);

    const guest = filterRegistry({ role: "guest", allowWrite: false, },).map((entry,) => entry.name);
    expect(guest,).toContain(WEB_SEARCH,);
    expect(guest,).not.toContain(SANDBOX_RUN,);

    // Write grant alone is not enough: sandbox_run declares minRole member,
    // so a guest is denied it even with allowWrite.
    const guestWithWrite = filterRegistry({ role: "guest", allowWrite: true, },).map((entry,) => entry.name);
    expect(guestWithWrite,).not.toContain(SANDBOX_RUN,);
    const memberWithWrite = filterRegistry({ role: "member", allowWrite: true, },).map((entry,) => entry.name);
    expect(memberWithWrite,).toContain(SANDBOX_RUN,);
  });

  test("the write-classified tools are ctx_call and sandbox_run", () => {
    const writers = TOOL_REGISTRY.filter((entry,) => entry.sideEffects === "write").map((entry,) => entry.name);
    expect(writers,).toEqual(["ctx_call", "sandbox_run", "ast_grep_rewrite", "memory_remember", "job_update",],);
  });

  test("the catalog lines carry both names and no schema", () => {
    const lines = catalogLines(TOOL_REGISTRY,).join("\n",);
    expect(lines,).toContain("web_search",);
    expect(lines,).toContain("sandbox_run",);
    expect(lines,).not.toContain("query",);
    expect(schemaFor(WEB_SEARCH,)?.name,).toBe(WEB_SEARCH,);
    expect(schemaFor(SANDBOX_RUN,)?.name,).toBe(SANDBOX_RUN,);
  });
});

describe("web_search delegation", () => {
  test("each description names its delegation target", () => {
    expect(webSearchTool.description,).toContain("MCP",);
    expect(sandboxRunTool.description,).toContain("lean-ctx",);
  });

  test("hands the resolved worktree root to the MCP transport", async () => {
    const dir = await mkdtemp(join(tmpdir(), "loop-lore-mcp-cwd-",),);
    const script = join(dir, "cwd-mcp-server.ts",);
    await writeFile(script, CWD_MCP_SERVER, "utf8",);

    const server: McpServerEntry = {
      transport: "stdio",
      command: process.execPath,
      args: [script,],
      allowlist: ["web_search",],
    };

    const seen: string[] = [];

    try {
      const tool = createWebSearchTool({
        server,
        cwd: dir,
        caller: (call,) => {
          seen.push(call.cwd ?? "",);
          return Promise.resolve("stub",);
        },
      },);

      expect((await tool.handler({ query: "x", },)).content,).toBe("stub",);
      expect(seen,).toEqual([dir,],);

      const real = createWebSearchTool({ server, cwd: dir, },);
      const result = await real.handler({ query: "x", },);
      expect(result.isError,).toBeUndefined();
      expect(result.content,).toContain(`cwd:${dir}`,);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  test("calls the configured MCP server over stdio", async () => {
    const dir = await mkdtemp(join(tmpdir(), "loop-lore-mcp-",),);
    const script = join(dir, "fake-mcp-server.ts",);
    await writeFile(script, FAKE_MCP_SERVER, "utf8",);

    try {
      const tool = createWebSearchTool({
        server: {
          transport: "stdio",
          command: process.execPath,
          args: [script,],
          allowlist: ["web_search",],
        },
      },);

      const result = await tool.handler({ query: "loop lore", },);

      expect(result.isError,).toBeUndefined();
      expect(result.content,).toContain("search:loop lore",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  test("answers a failed delegation with a structured error", async () => {
    const tool = createWebSearchTool({
      server: { transport: "stdio", command: "/nonexistent/mcp-server", },
      caller: () => Promise.reject(new Error("boom",),),
    },);

    const result = await tool.handler({ query: "loop lore", },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("web_search failed",);
    expect(result.content,).toContain("boom",);
  });

  test("names the missing MCP server instead of guessing one", async () => {
    const tool = createWebSearchTool({ caller: () => Promise.resolve("never",), },);
    const result = await tool.handler({ query: "loop lore", },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("no MCP server exposes",);
  });

  test("rejects an empty query before touching the server", async () => {
    let called = false;
    const tool = createWebSearchTool({
      server: { transport: "stdio", command: "/nonexistent/mcp-server", },
      caller: () => {
        called = true;
        return Promise.resolve("never",);
      },
    },);

    const result = await tool.handler({ query: "  ", },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("non-empty query",);
    expect(called,).toBe(false,);
  });

  test("web_search keeps configured env without inheriting the server env", async () => {
    const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-mcp-env-",),);
    const script = join(dir, "fake-mcp-server.ts",);
    await writeFile(script, FAKE_MCP_SERVER, "utf8",);
    process.env.SERVER_ONLY_SECRET = "must-not-leak";

    try {
      const tool = createWebSearchTool({
        server: {
          transport: "stdio",
          command: process.execPath,
          args: [script,],
          allowlist: ["web_search",],
          env: { CONFIGURED_SEARCH_VAR: "kept", },
        },
      },);

      const result = await tool.handler({ query: "__env__", },);

      expect(result.isError,).toBeUndefined();
      expect(result.content,).toContain("serverSecret=unset",);
      expect(result.content,).toContain("configured=kept",);
    } finally {
      delete process.env.SERVER_ONLY_SECRET;
      await rm(dir, { recursive: true, force: true, },);
    }
  });
});

describe("sandbox_run delegation", () => {
  test("reuses the lean-ctx call path", async () => {
    const fake = fakeSpawn("ok",);
    const tool = createSandboxRunTool({ spawn: fake.spawn, cwd: "/repo", },);
    const result = await tool.handler({ code: "print(1)", language: "python", },);

    expect(result.isError,).toBeUndefined();
    expect(SANDBOX_CTX_TOOL,).toBe("ctx_execute",);
    expect(fake.calls()?.cmd,).toEqual([
      "lean-ctx",
      "call",
      SANDBOX_CTX_TOOL,
      "--project-root",
      "/repo",
      "--json",
      JSON.stringify({ action: "code", code: "print(1)", language: "python", },),
    ],);
  });

  test("rejects an empty program before spawning", async () => {
    const fake = fakeSpawn("ok",);
    const tool = createSandboxRunTool({ spawn: fake.spawn, },);
    const result = await tool.handler({ code: "", },);

    expect(result.isError,).toBe(true,);
    expect(result.content,).toContain("non-empty code",);
    expect(fake.calls(),).toBeUndefined();
  });

  test("sandbox_run uses the scoped cwd and env from the tool context", async () => {
    const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "loop-lore-sandbox-scope-",),);
    try {
      const fake = fakeSpawn("ok",);
      const tool = createSandboxRunTool({ spawn: fake.spawn, },);
      const scope = { cwd: dir, root: dir, env: { SCOPED_VAR: "visible", }, };
      const result = await tool.handler({ code: "print(1)", }, { scope, } as never,);

      expect(result.isError,).toBeUndefined();
      expect(fake.calls()?.cmd,).toContain(dir,);
      expect(fake.calls()?.env.SCOPED_VAR,).toBe("visible",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });
});
