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
import { createMcpBridgePlugin, } from "../../../packages/plugins/core/mcp-bridge/plugin";
import type { McpServerEntry, } from "../../config/schema";
import type { PluginContext, } from "../../plugins/types";
import type { McpClientConfig, McpClientLike, McpToolInfo, } from "./client";
import { McpClient, mcpToolToDefinition, toolErrorResult, transportFor, } from "./client";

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
