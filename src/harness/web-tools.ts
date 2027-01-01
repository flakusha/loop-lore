// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * web-tools.ts — the opt-in external tool set: web_search, sandbox_run and
 * the gate that registers them.
 *
 * web_search delegates to a configured stdio MCP server (`[mcp.servers.*]` in
 * the app config); no search is reimplemented here and no dependency is added
 * — `@modelcontextprotocol/sdk` is already declared in package.json.
 * sandbox_run delegates to the lean-ctx MCP execute tool through the SAME
 * argv-only spawn path `ctx_call` uses. It executes code, so the registry
 * classifies it as a write tool (fail closed) — only an explicitly granted
 * caller inherits it.
 *
 * The set registers only when LOOP_LORE_EXTERNAL_TOOLS=1 (see
 * {@link optInExternalTools}): a production chat server must not expose
 * network search or code execution by default.
 */
import { Client, } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, } from "@modelcontextprotocol/sdk/client/stdio.js";
import { loadConfig, } from "../config/load";
import type { Config, McpServerEntry, } from "../config/schema";
import { drainStdioStderr, } from "../integrations/mcp/client";
import type { ToolDefinition, ToolResult, } from "../plugins/types";
import { jsonStringifyOr, } from "../utils";
import { astGrepRewriteTool, astGrepSearchTool, } from "./ast-grep-tools";
import {
  ctxCallTool,
  DEFAULT_TIMEOUT_MS,
  errorResult,
  type ExternalToolOptions,
  externalToolsEnabled,
  rtkRunTool,
  runCtxTool,
} from "./external-tools";
import { scopedSpawnOptions, } from "./tool-scope";

/** Canonical tool names — referenced by the prompt catalog and tests. */
export const WEB_SEARCH = "web_search";
export const SANDBOX_RUN = "sandbox_run";

/** The lean-ctx MCP tool `sandbox_run` delegates to. */
export const SANDBOX_CTX_TOOL = "ctx_execute";

/** The MCP tool `web_search` calls on the configured server. */
const SEARCH_MCP_TOOL = "web_search";

/** Connect + call timeout for one MCP round trip. */
const DEFAULT_MCP_TIMEOUT_MS = 20_000;

/** One MCP tool call. */
export interface McpCall {
  /** The stdio MCP server to call. */
  server: McpServerEntry;
  /** Tool name on that server. */
  tool: string;
  /** Arguments for the tool. */
  args: Record<string, unknown>;
  /** Per-call timeout in ms. */
  timeoutMs: number;
  /** Abort signal from the execution context. */
  signal?: AbortSignal;
  /** Resolved worktree root handed to the stdio child as its cwd. */
  cwd?: string;
}

/** The MCP call seam — production spawns the server, tests inject a stub. */
export type McpToolCaller = (call: McpCall,) => Promise<string>;

/** Options for the web_search tool. */
export interface WebSearchToolOptions {
  /** The MCP server to delegate to; resolved from the config when absent. */
  server?: McpServerEntry;
  /** Tool name exposed by that server. */
  toolName?: string;
  /** Injected MCP caller — tests never spawn a server. */
  caller?: McpToolCaller;
  /** Connect + call timeout in ms. */
  timeoutMs?: number;
  /** Resolved worktree root for the spawned MCP server. */
  cwd?: string;
}

/** The MCP tool result fields this module reads. */
interface McpToolResult {
  /** Content blocks returned by the server. */
  content?: { type: string; text?: string }[];
  /** Whether the server reported a tool-level error. */
  isError?: boolean;
}

/**
 * Whether an MCP result carries content blocks.
 * @param value - the raw SDK result
 * @returns true when the result carries content blocks
 */
function isToolResult(value: unknown,): value is McpToolResult {
  return typeof value === "object" && value !== null && "content" in value;
}

/**
 * Call one tool on a stdio MCP server through the MCP SDK.
 * @param call - the server, tool, arguments, timeout and abort signal
 * @returns the server's text content
 * @throws when the server cannot be reached or reports a tool error
 */
async function callMcpTool(call: McpCall,): Promise<string> {
  const command = call.server.command;
  if (!command) { throw new Error("the MCP server has no command",); }
  if (call.server.transport !== "stdio") {
    throw new Error(`the MCP server transport "${call.server.transport}" is not supported`,);
  }

  const client = new Client({ name: "loop-lore-web-search", version: "0.0.0", }, { capabilities: {}, },);
  const transport = new StdioClientTransport({
    command,
    args: call.server.args ?? [],
    // ponytail: an unset config env would let an SDK upgrade inherit process.env;
    // the configured env is passed verbatim by operator trust — scrubbing would drop search credentials.
    env: call.server.env ?? {},
    stderr: "pipe",
    cwd: call.cwd,
  },);

  drainStdioStderr(transport,);

  // An aborted request closes the server, which rejects the pending call.
  const onAbort = () => {
    void client.close();
  };

  call.signal?.addEventListener("abort", onAbort, { once: true, },);

  try {
    await client.connect(transport,);
    const raw: unknown = await client.callTool(
      { name: call.tool, arguments: call.args, },
      undefined,
      { timeout: call.timeoutMs, },
    );

    if (!isToolResult(raw,)) { return jsonStringifyOr(raw,); }

    const texts: string[] = [];
    for (const block of raw.content ?? []) {
      if (block.type === "text" && typeof block.text === "string") { texts.push(block.text,); }
    }

    const text = texts.length > 0 ? texts.join("\n",) : jsonStringifyOr(raw,);
    if (raw.isError === true) { throw new Error(text,); }
    return text;
  } finally {
    call.signal?.removeEventListener("abort", onAbort,);
    try {
      await client.close();
    } catch {
      // The call outcome is what matters — a failed teardown must not mask it.
    }
  }
}

/**
 * Find the configured stdio MCP server that exposes `toolName`.
 * @param toolName - the tool the server must allowlist
 * @returns the server entry, or undefined when none is configured
 */
function resolveSearchServer(toolName: string,): McpServerEntry | undefined {
  let config: Config;
  try {
    // ponytail: re-reads the config file per call — hot-reload friendly; cache
    // it if web_search calls ever get hot.
    config = loadConfig();
  } catch {
    return undefined;
  }

  const mcp = config.mcp;
  if (!mcp?.enabled) { return undefined; }
  for (const entry of Object.values(mcp.servers ?? {},)) {
    if (entry.enabled === false) { continue; }
    if (entry.transport !== "stdio") { continue; }
    if (!entry.allowlist?.includes(toolName,)) { continue; }
    return entry;
  }

  return undefined;
}

/**
 * Build the web_search tool — delegates to the configured MCP search server.
 * @param options - see {@link WebSearchToolOptions}
 * @returns the tool definition
 */
export function createWebSearchTool(options: WebSearchToolOptions = {},): ToolDefinition {
  const toolName = options.toolName ?? SEARCH_MCP_TOOL;
  const caller = options.caller ?? callMcpTool;
  const timeoutMs = options.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;

  return {
    name: WEB_SEARCH,
    description:
      "Search the web through the configured MCP search server (config [mcp.servers.*]). Pass {query}; the server's own search tool does the work. Never invent a fetch or browse tool.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1, description: "The search query.", },
      },
      required: ["query",],
      additionalProperties: false,
    },
    timeoutMs,
    handler: async (params, ctx,): Promise<ToolResult> => {
      const query = params.query;
      if (typeof query !== "string" || query.trim().length === 0) {
        return errorResult("web_search requires a non-empty query",);
      }

      const server = options.server ?? resolveSearchServer(toolName,);
      if (!server) {
        return errorResult(
          `no MCP server exposes "${toolName}" — configure [mcp.servers.*] with transport "stdio" and the tool in its allowlist`,
        );
      }

      try {
        const content = await caller({
          server,
          tool: toolName,
          args: { query, },
          timeoutMs,
          cwd: options.cwd,
          signal: ctx?.signal,
        },);

        return { content, metadata: { tool: WEB_SEARCH, server: server.command ?? "", }, };
      } catch (error) {
        return errorResult(`web_search failed: ${error instanceof Error ? error.message : String(error,)}`,);
      }
    },
  };
}

/**
 * Build the sandbox_run tool — delegates to the lean-ctx execute tool.
 * @param options - the shared external tool options (spawn seam, cwd, timeout)
 * @returns the tool definition
 */
export function createSandboxRunTool(options: ExternalToolOptions = {},): ToolDefinition {
  return {
    name: SANDBOX_RUN,
    description:
      "Run code in the lean-ctx sandbox (MCP ctx_execute). Pass {code, language}; the sandboxed lean-ctx process runs it and returns its output. It executes code, so it is write-gated — a scoped subagent needs an explicit write grant to inherit it. Never invent a shell or a raw exec tool.",
    parameters: {
      type: "object",
      properties: {
        code: { type: "string", minLength: 1, description: "The source code to run in the sandbox.", },
        language: {
          type: "string",
          description:
            "javascript|typescript|python|shell|ruby|go|rust|php|perl (the sandbox's own default when omitted).",
        },
      },
      required: ["code",],
      additionalProperties: false,
    },
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    handler: async (params, ctx,): Promise<ToolResult> => {
      const code = params.code;
      if (typeof code !== "string" || code.trim().length === 0) {
        return errorResult("sandbox_run requires a non-empty code argument",);
      }

      const language = params.language;
      if (language !== undefined && typeof language !== "string") {
        return errorResult("sandbox_run language must be a string",);
      }

      try {
        return await runCtxTool(
          SANDBOX_CTX_TOOL,
          { action: "code", code, ...(language === undefined ? {} : { language, }), },
          scopedSpawnOptions(options, ctx,),
          ctx?.signal,
        );
      } catch (error) {
        return errorResult(`sandbox_run failed: ${error instanceof Error ? error.message : String(error,)}`,);
      }
    },
  };
}

/** Default definitions used by the core plugin registration. */
export const webSearchTool = createWebSearchTool();
export const sandboxRunTool = createSandboxRunTool();

/**
 * The opt-in external tool set the core plugin registration pushes.
 * @param env - env to inspect (defaults to the process environment)
 * @returns the tools to register — empty unless LOOP_LORE_EXTERNAL_TOOLS=1
 */
export function optInExternalTools(env: NodeJS.ProcessEnv = process.env,): readonly ToolDefinition[] {
  if (!externalToolsEnabled(env,)) { return []; }
  return [rtkRunTool, ctxCallTool, webSearchTool, sandboxRunTool, astGrepSearchTool, astGrepRewriteTool,];
}
