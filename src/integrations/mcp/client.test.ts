// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit coverage for the MCP → ToolDefinition mapping. No real process or port:
 * both the SDK client and transport are injected fakes.
 */

import { StdioClientTransport, } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport, } from "@modelcontextprotocol/sdk/shared/transport.js";
import { describe, expect, mock, test, } from "bun:test";
import type { PassThrough, } from "node:stream";
import { createMcpBridgePlugin, } from "../../../packages/plugins/core/mcp-bridge/plugin";
import type { McpServerEntry, } from "../../config/schema";
import type { PluginContext, } from "../../plugins/types";
import type { McpClientConfig, McpClientLike, McpToolInfo, } from "./client";
import {
  drainStdioStderr,
  MAX_MCP_RESULT_CHARS,
  MAX_MCP_TOOLS,
  McpClient,
  mcpErrorText,
  mcpToolToDefinition,
  toolErrorResult,
  transportFor,
} from "./client";

const SERVER: McpServerEntry = { transport: "stdio", command: "lean-ctx", allowlist: ["ctx_read",], timeoutMs: 1234, };
const CONFIG: McpClientConfig = { namespace: "lean-ctx", server: SERVER, };
const TOOL: McpToolInfo = {
  name: "ctx_read",
  description: "Read a file",
  inputSchema: { type: "object", properties: { path: { type: "string", }, }, required: ["path",], },
};

/** Minimal transport that satisfies the SDK surface without I/O. */
function fakeTransport(): Transport {
  return { async start() {}, async send() {}, async close() {}, };
}

/** SDK-client fake with per-test overrides. */
function fakeClient(overrides: Partial<McpClientLike> = {},): McpClientLike {
  return {
    connect: mock(async () => {},),
    listTools: mock(async () => ({ tools: [TOOL,], })),
    callTool: mock(async () => ({ content: [{ type: "text", text: "ok", },], isError: false, })),
    close: mock(async () => {},),
    ...overrides,
  };
}

function newClient(overrides: Partial<McpClientLike> = {}, config = CONFIG,): McpClient {
  return new McpClient(config, { client: fakeClient(overrides,), transport: fakeTransport(), },);
}

describe("transportFor", () => {
  test("builds both configured transports without connecting", () => {
    expect(transportFor({ transport: "stdio", command: "lean-ctx", },),).toBeInstanceOf(StdioClientTransport,);
    expect(transportFor({ transport: "http", url: "http://127.0.0.1:1/mcp", },),)
      .toBeInstanceOf(StreamableHTTPClientTransport,);

    expect(() => transportFor({ transport: "stdio", },)).toThrow();
    expect(() => transportFor({ transport: "http", },)).toThrow();
  });

  test("transportFor drains stdio stderr instead of buffering it unboundedly", async () => {
    const transport = transportFor({ transport: "stdio", command: "lean-ctx", },) as StdioClientTransport;
    const stderr = transport.stderr as unknown as PassThrough;
    // 1 MiB into the SDK PassThrough: without a flowing consumer this all
    // stays buffered (readableLength > 0) for the connection's lifetime.
    stderr.write("x".repeat(1024 * 1024,),);
    await Bun.sleep(10,);
    expect(stderr.readableLength,).toBe(0,);
  });

  test("drainStdioStderr puts the stderr PassThrough in flowing discard mode", async () => {
    const transport = new StdioClientTransport({ command: "lean-ctx", stderr: "pipe", },);
    drainStdioStderr(transport,);
    const stderr = transport.stderr as unknown as PassThrough;
    stderr.write("y".repeat(1024 * 1024,),);
    await Bun.sleep(10,);
    expect(stderr.readableLength,).toBe(0,);
  });
});

describe("listTools", () => {
  test("drops malformed tool schemas instead of registering them", async () => {
    const malformed = [
      { name: "no_schema", },
      { name: "bad_type", inputSchema: { type: "array", }, },
      { name: "bad_properties", inputSchema: { type: "object", properties: "nope", }, },
      { name: "bad_required", inputSchema: { type: "object", required: "path", }, },
      {},
    ];

    const client = newClient({ listTools: mock(async () => ({ tools: [TOOL, ...malformed,], })), },);
    expect(await client.listTools(),).toEqual([TOOL,],);
  });
});

describe("mcpToolToDefinition", () => {
  test("namespaces the tool and maps inputSchema to JSON Schema parameters", async () => {
    const sdk = fakeClient();
    const client = new McpClient(CONFIG, { client: sdk, transport: fakeTransport(), },);
    const def = mcpToolToDefinition(client, TOOL, new Set(),);
    expect(def,).toBeDefined();
    expect(def?.name,).toBe("lean-ctx__ctx_read",);
    expect(def?.description,).toBe("Read a file",);
    expect(def?.parameters,).toEqual(TOOL.inputSchema,);
    expect(def?.timeoutMs,).toBe(1234,);

    const result = await def?.handler({ path: "notes.txt", },);
    expect(result,).toEqual({ content: "ok", isError: false, },);
    expect(sdk.callTool,).toHaveBeenCalledWith(
      { name: "ctx_read", arguments: { path: "notes.txt", }, },
      undefined,
      { signal: undefined, timeout: 1234, },
    );
  });

  test("skips a namespaced name already owned by the registry", () => {
    const client = newClient();
    expect(mcpToolToDefinition(client, TOOL, new Set(["lean-ctx__ctx_read",],),),).toBeUndefined();
  });

  test("preserves isError as a tool result, never a throw", async () => {
    const client = newClient({
      callTool: mock(async () => ({ content: [{ type: "text", text: "denied", },], isError: true, })),
    },);

    const def = mcpToolToDefinition(client, TOOL, new Set(),);
    expect(await def?.handler({},),).toEqual({ content: "denied", isError: true, },);
  });

  test("turns transport failures into error results", async () => {
    const client = newClient({
      callTool: mock(async () => {
        throw new Error("server gone",);
      },),
    },);

    const def = mcpToolToDefinition(client, TOOL, new Set(),);
    const result = await def?.handler({},);
    expect(result?.isError,).toBe(true,);
    expect(result?.content,).toContain("server gone",);
  });

  test("timeout 0 keeps the native no-timeout contract", async () => {
    const sdk = fakeClient();
    const config: McpClientConfig = {
      namespace: "lean-ctx",
      server: { transport: "http", url: "http://127.0.0.1/mcp", timeoutMs: 0, },
    };

    const client = new McpClient(config, { client: sdk, transport: fakeTransport(), },);
    const def = mcpToolToDefinition(client, TOOL, new Set(),);

    expect(def?.timeoutMs,).toBe(Number.MAX_SAFE_INTEGER,);
    await def?.handler({},);
    expect(sdk.callTool,).toHaveBeenCalledWith(
      { name: "ctx_read", arguments: {}, },
      undefined,
      { signal: undefined, timeout: Number.MAX_SAFE_INTEGER, },
    );
  });
});

describe("createMcpBridgePlugin", () => {
  test("registers allowlisted tools and closes every client on unload", async () => {
    const calls: { connected: boolean; closed: number } = { connected: false, closed: 0, };
    const client = new McpClient(CONFIG, {
      client: fakeClient({
        connect: mock(async () => {
          calls.connected = true;
        },),
        listTools: mock(async () => ({
          tools: [TOOL, { name: "ctx_execute", inputSchema: { type: "object", }, },],
        })),
        close: mock(async () => {
          calls.closed += 1;
        },),
      },),
      transport: fakeTransport(),
    },);

    const defs: { name: string }[] = [];
    const context = {
      registerTool: (def: { name: string },) => {
        defs.push(def,);
      },
      logger: { info() {}, warn() {}, error() {}, debug() {}, },
    } as unknown as PluginContext;

    const manifest = createMcpBridgePlugin({
      config: { enabled: true, servers: { "lean-ctx": SERVER, }, },
      createClient: () => client,
    },);

    await manifest.onLoad?.(context,);
    expect(calls.connected,).toBe(true,);
    expect(defs.map((def,) => def.name),).toEqual(["lean-ctx__ctx_read",],);
    await manifest.onUnload?.();
    expect(calls.closed,).toBe(1,);
  });

  test("connects nothing when mcp is disabled or the server has no allowlist", async () => {
    const connect = mock(async () => {},);
    const manifest = createMcpBridgePlugin({
      config: { enabled: false, servers: { "lean-ctx": SERVER, }, },
      createClient: () => newClient({ connect, },),
    },);

    await manifest.onLoad?.({} as PluginContext,);
    expect(connect,).not.toHaveBeenCalled();

    const other = createMcpBridgePlugin({
      config: { enabled: true, servers: { "lean-ctx": { transport: "stdio", command: "lean-ctx", }, }, },
      createClient: () => newClient({ connect, },),
    },);

    await other.onLoad?.({} as PluginContext,);
    expect(connect,).not.toHaveBeenCalled();
  });

  test("redacts credentials in the unavailable-server warning", async () => {
    const warnings: string[] = [];
    const logger = {
      info() {},
      error() {},
      debug() {},
      warn: (message: string, meta: { error: string },) => {
        warnings.push(`${message} ${meta.error}`,);
      },
    };

    const context = { registerTool() {}, logger, } as unknown as PluginContext;
    const manifest = createMcpBridgePlugin({
      config: {
        enabled: true,
        servers: { files: { transport: "http", url: "http://127.0.0.1:1/mcp", allowlist: ["read_file",], }, },
      },
      createClient: () =>
        newClient({
          connect: mock(async () => {
            throw new Error("connect https://user:pass@example.com/mcp?token=s3cr3t failed: Bearer abc123",);
          },),
        },),
    },);

    await manifest.onLoad?.(context,);
    const logged = warnings.join("\n",);
    expect(logged,).toContain("MCP server unavailable",);
    expect(logged,).not.toContain("pass@",);
    expect(logged,).not.toContain("s3cr3t",);
    expect(logged,).not.toContain("abc123",);
  });
});

describe("toolErrorResult", () => {
  test("turns Error and non-Error throws into canonical ToolResult errors", () => {
    expect(toolErrorResult(new Error("boom",),),).toEqual({
      content: '{"error":"boom"}',
      isError: true,
    },);

    expect(toolErrorResult("plain failure",),).toEqual({
      content: '{"error":"plain failure"}',
      isError: true,
    },);
  });
});

describe("bounded MCP listing and results", () => {
  test("listTools caps a large remote listing", async () => {
    const tools = Array.from({ length: MAX_MCP_TOOLS + 10, }, (_, i,) => ({
      name: `tool_${i}`,
      inputSchema: { type: "object", },
    }),);

    const client = newClient({ listTools: mock(async () => ({ tools, })), },);
    const listed = await client.listTools();
    expect(listed.length,).toBe(MAX_MCP_TOOLS,);
  });

  test("a tool result caps text and non-text output but keeps isError", async () => {
    const client = newClient({
      callTool: mock(async () => ({
        content: [
          { type: "text", text: "x".repeat(MAX_MCP_RESULT_CHARS + 100,), },
          ...Array.from({ length: 12, }, () => ({ type: "image", data: "y", }),),
        ],
        isError: true,
      })),
    },);

    const result = await client.callTool("big", {},);
    expect(result.isError,).toBe(true,);
    expect(result.content.length,).toBeLessThan(MAX_MCP_RESULT_CHARS + 100,);
    expect(result.content,).toContain("truncated after",);
    const blocks = result.metadata?.nonTextContent;
    expect(Array.isArray(blocks,) ? blocks.length : 0,).toBe(8,);
  });

  test("credential-bearing errors are redacted before they become results", () => {
    const message = "fetch https://user:pass@example.com/mcp?token=s3cr3t failed: Bearer abc123";
    const redacted = mcpErrorText(new Error(message,),);
    expect(redacted,).not.toContain("pass@",);
    expect(redacted,).not.toContain("s3cr3t",);
    expect(redacted,).not.toContain("abc123",);
    expect(toolErrorResult(new Error(message,),).content,).not.toContain("s3cr3t",);
  });
});
