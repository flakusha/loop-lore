// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * client.ts — outbound MCP client → `ToolDefinition` bridge.
 *
 * One `McpClient` per configured server: stdio or Streamable HTTP, both from
 * the already-declared v1 SDK. `mcpToolToDefinition` maps a `tools/list` item
 * onto the plugin tool contract; the handler calls the SDK and returns a
 * `ToolResult`, so execution still flows through `registerTool()` →
 * `executePluginTool()` with its existing role gate and timeout. No second
 * execution path, and no resources/prompts/sampling surface in v1.
 */

import { Client, } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport, } from "@modelcontextprotocol/sdk/shared/transport.js";
import { loadConfig, } from "../../config/load";
import type { McpConfig, McpServerEntry, } from "../../config/schema";
import { ChatParticipantRole, } from "../../db/enums-core/actors";
import type { ToolRegistryEntry, } from "../../harness/tool-registry";
import { registry, } from "../../plugins/registry";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "../../plugins/types";
import { asRecord, jsonStringifyOr, } from "../../utils";
/** Bound the advertised tool list so one server cannot flood a turn. */
export const MAX_MCP_TOOLS = 50;
/** Bound a single tool result before it re-enters the model turn. */
export const MAX_MCP_RESULT_CHARS = 64 * 1024;
/** Non-text blocks are capped alongside `content`. */
const MAX_MCP_NON_TEXT_BLOCKS = 8;

/** One configured server plus the registry namespace its tools are given. */
export interface McpClientConfig {
  namespace: string;
  server: McpServerEntry;
}

/** One MCP tool from `tools/list` — only schema-valid items reach the registry. */
export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/** The SDK surface the bridge uses; tests inject a fake. */
export interface McpClientLike {
  connect(transport: Transport,): Promise<void>;
  listTools(): Promise<{ tools: readonly unknown[] }>;
  callTool(
    params: { name: string; arguments: Record<string, unknown> },
    resultSchema?: unknown,
    options?: { signal?: AbortSignal; timeout?: number },
  ): Promise<unknown>;
  close(): Promise<void>;
}

/** Test seams: no fixed stdio process or network endpoint in unit tests. */
export interface McpClientDeps {
  client?: McpClientLike;
  transport?: Transport;
}

/**
 * Build the SDK transport named by the config. Both constructors are lazy —
 * no process is spawned and no socket is opened until `connect()`.
 * @param server - configured MCP server
 * @returns the SDK transport
 * @throws when a stdio server has no command or an http server has no url
 */
/**
 * Drain-and-discard a stdio transport's stderr.
 *
 * With `stderr: "pipe"` the SDK creates a PassThrough at construction and
 * pipes child stderr into it on start; nobody reading it buffers that output
 * unboundedly in memory for the life of the connection. A flowing `data`
 * listener retains nothing (cap = 0), so the child never blocks either.
 * Call immediately after constructing the transport, before `connect()`.
 * @param transport - a stdio transport built with `stderr: "pipe"`
 */
export function drainStdioStderr(transport: StdioClientTransport,): void {
  transport.stderr?.on("data", () => undefined,);
}

export function transportFor(server: McpServerEntry,): Transport {
  if (server.transport === "stdio") {
    if (!server.command) { throw new Error("MCP stdio server has no command",); }
    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args ?? [],
      env: server.env,
      stderr: "pipe",
    },);

    drainStdioStderr(transport,);
    return transport;
  }

  if (!server.url) { throw new Error("MCP http server has no url",); }
  return new StreamableHTTPClientTransport(new URL(server.url,), {
    requestInit: { headers: server.headers, },
  },);
}

/** One connection to one configured MCP server. */
export class McpClient {
  private readonly client: McpClientLike;
  private readonly transport: Transport;

  constructor(readonly config: McpClientConfig, deps: McpClientDeps = {},) {
    this.client = deps.client ??
      new Client({ name: "loop-lore-mcp", version: "0.0.0", }, { capabilities: {}, },);

    this.transport = deps.transport ?? transportFor(config.server,);
  }

  /** Initialize the session (stdio spawn / HTTP handshake). */
  async connect(): Promise<void> {
    await this.client.connect(this.transport,);
  }

  /** List tools, dropping malformed schemas instead of registering them. */
  async listTools(limit = MAX_MCP_TOOLS,): Promise<McpToolInfo[]> {
    const result = await this.client.listTools();
    const cap = Math.max(0, Math.min(limit, MAX_MCP_TOOLS,),);
    return result.tools.filter(isMcpTool,).slice(0, cap,);
  }

  /** Call a remote tool; every failure becomes an error result, never a throw. */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    ctx?: ToolExecutionContext,
  ): Promise<ToolResult> {
    try {
      const raw = await this.client.callTool(
        { name, arguments: args, },
        undefined,
        {
          signal: ctx?.signal,
          timeout: this.config.server.timeoutMs === 0
            ? Number.MAX_SAFE_INTEGER
            : this.config.server.timeoutMs || undefined,
        },
      );

      return mcpResultToToolResult(raw,);
    } catch (error) {
      return toolErrorResult(error,);
    }
  }

  /** Close the SDK client, which closes its attached transport. */
  async close(): Promise<void> {
    await this.client.close();
  }
}

/**
 * Map one MCP tool to a registry tool. Namespaced as `namespace__name` so a
 * remote tool cannot shadow a native one; a colliding name is skipped.
 * @param client - the connection that serves the tool
 * @param tool - validated tool listing
 * @param takenNames - names already owned by the registry
 * @returns the definition, or undefined on collision
 */
export function mcpToolToDefinition(
  client: McpClient,
  tool: McpToolInfo,
  takenNames: ReadonlySet<string>,
): ToolDefinition | undefined {
  const name = `${client.config.namespace}__${tool.name}`;
  if (takenNames.has(name,)) { return undefined; }
  // Config uses 0 for "no timeout"; executePluginTool's default is otherwise
  // the native tool timeout, so mirror that value onto the definition.
  const timeoutMs = client.config.server.timeoutMs === 0
    ? Number.MAX_SAFE_INTEGER
    : client.config.server.timeoutMs;

  return {
    name,
    description: tool.description ?? `MCP tool ${tool.name} (${client.config.namespace})`,
    parameters: tool.inputSchema,
    handler: (params, ctx,) => client.callTool(tool.name, params, ctx,),
    timeoutMs,
  };
}

/** Strip userinfo, bearer tokens and secret-looking query values from error text. */
export function mcpErrorText(error: unknown,): string {
  const message = error instanceof Error ? error.message : String(error,);
  return message
    .replace(/\/\/[^/@\s]+@/g, "//***@",)
    .replace(/\b(Bearer|token|api[_-]?key|authorization)\s+([^\s,;]+)/gi, "$1 ***",)
    .replace(/([?&](?:token|key|api[_-]?key|access_token)=)[^&#\s]+/gi, "$1***",);
}

/** Canonical error shape shared with `executePluginTool`. */
export function toolErrorResult(error: unknown,): ToolResult {
  return {
    content: jsonStringifyOr({ error: mcpErrorText(error,), },),
    isError: true,
  };
}

/** Convert an MCP `tools/call` result into the registry's `ToolResult`. */
function mcpResultToToolResult(raw: unknown,): ToolResult {
  const record = asRecord(raw,);
  const blocks = Array.isArray(record?.content,) ? record.content : [];
  const texts: string[] = [];
  const other: unknown[] = [];
  for (const block of blocks) {
    const item = asRecord(block,);
    if (item?.type === "text" && typeof item.text === "string") { texts.push(item.text,); }
    else { other.push(block,); }
  }

  const joined = texts.length > 0 ? texts.join("\n",) : jsonStringifyOr(raw,);
  const content = joined.length > MAX_MCP_RESULT_CHARS
    ? `${joined.slice(0, MAX_MCP_RESULT_CHARS,)}\n… truncated after ${MAX_MCP_RESULT_CHARS} characters`
    : joined;

  const metadata = other.length > 0 ? { nonTextContent: other.slice(0, MAX_MCP_NON_TEXT_BLOCKS,), } : undefined;
  return metadata
    ? { content, metadata, isError: record?.isError === true, }
    : { content, isError: record?.isError === true, };
}

/** Fail closed: an unusable tool listing never becomes a registry entry. */
function isMcpTool(value: unknown,): value is McpToolInfo {
  const tool = asRecord(value,);
  if (!tool || typeof tool.name !== "string" || tool.name.length === 0) { return false; }
  if (tool.description !== undefined && typeof tool.description !== "string") { return false; }
  const schema = asRecord(tool.inputSchema,);
  if (schema?.type !== "object") { return false; }
  if (schema.properties !== undefined && !asRecord(schema.properties,)) { return false; }
  if (schema.required !== undefined && !Array.isArray(schema.required,)) { return false; }
  return true;
}

/** Native namespaces already shipped as first-class tools — never duplicate them. */
const MCP_NATIVE_NAMESPACES = new Set(["rtk", "lean-ctx",],);

/** Seams for MCP catalog discovery; no client, transport or network is created. */
export interface McpDiscoveryOptions {
  config?: McpConfig;
  tools?: readonly ToolDefinition[];
}

/** Resolve config and definitions without connecting to any server. */
function mcpDiscoveryContext(options: McpDiscoveryOptions,) {
  let config = options.config;
  if (config === undefined) {
    try {
      config = loadConfig().mcp;
    } catch {
      config = undefined;
    }
  }

  return { config, tools: options.tools ?? registry.getAllTools(), };
}

/** Fail-closed metadata shared by every MCP row. */
const MCP_ROW = {
  domain: "mcp",
  cost: "cheap",
  sideEffects: "write",
  minRole: ChatParticipantRole.Guest,
  requiresExternalTools: true,
  discoveryOnly: false,
  vendor: null,
} satisfies Partial<ToolRegistryEntry>;

/**
 * Registry rows for MCP tools already registered by the core bridge plugin.
 * Unreachable or unregistered tools are omitted; nothing connects here.
 * @param options config/definition seams (production uses the defaults)
 * @returns metadata rows limited to MAX_MCP_TOOLS
 */
export function mcpRegistryEntries(options: McpDiscoveryOptions = {},): ToolRegistryEntry[] {
  const { config, tools, } = mcpDiscoveryContext(options,);
  if (!config?.enabled) { return []; }
  const registered = new Set(tools.map((tool,) => tool.name),);
  const rows: ToolRegistryEntry[] = [];
  for (const [namespace, server,] of Object.entries(config.servers ?? {},)) {
    if (server.enabled === false || MCP_NATIVE_NAMESPACES.has(namespace,)) { continue; }
    for (const toolName of (server.allowlist ?? []).slice(0, MAX_MCP_TOOLS,)) {
      const name = `${namespace}__${toolName}`;
      if (!registered.has(name,) || rows.some((row,) => row.name === name)) { continue; }
      rows.push({ name, ...MCP_ROW, },);
      if (rows.length >= MAX_MCP_TOOLS) { return rows; }
    }
  }

  return rows;
}

/**
 * The callable MCP definitions the assistant commands may invoke.
 * @param options config/definition seams
 * @returns bridge-registered definitions matching the configured allowlists
 */
export function mcpToolDefinitions(options: McpDiscoveryOptions = {},): readonly ToolDefinition[] {
  const { config, tools, } = mcpDiscoveryContext(options,);
  const allowed = new Set(mcpRegistryEntries({ config, tools, },).map((row,) => row.name),);
  return tools.filter((tool,) => allowed.has(tool.name,));
}
