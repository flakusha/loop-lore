// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Narrow MCP facade surface carried as server-originated JSON-RPC requests on
 * an existing ACP connection. No second SDK and no second tool catalog:
 * discovery reads the facade registry's manifest, execution is runFacadeOp
 * with the context the host supplies for the current authenticated caller.
 * That context is never taken from request params — an agent cannot name a
 * principal. Error payloads are redacted to a stable code plus a fixed
 * status message; handler text never reaches the wire.
 */

import { getChildLogger, } from "../../logger";
import { safeJsonStringify, } from "../../utils";
import { type FacadeRegistry, runFacadeOp, } from "../loop-lore-facade/registry";
import type { FacadeContext, } from "../loop-lore-facade/types";
import { JsonRpcRequestError, } from "./jsonrpc-process";

/** The only `mcp/*` methods this bridge answers. */
const MCP_ACP_METHODS = ["mcp/list_tools", "mcp/call_tool", "mcp/ping",] as const;

/** Whether `method` belongs to the MCP-over-ACP allowlist. */
export function isMcpAcpMethod(method: string,): boolean {
  return (MCP_ACP_METHODS as readonly string[]).includes(method,);
}

/** Logger; null-safe — a request may arrive before logger init. */
const log = (): ReturnType<typeof getChildLogger> => getChildLogger("harness-acp-mcp",);

const MAX_TOOL_NAME_CHARS = 256;
const MAX_ARGS_BYTES = 64 * 1024;
const NO_CONTEXT = -32001;
const FAILED = -32000;

/** Stable error codes safe to echo; every other code becomes `facade_error`. */
const ERROR_CODES = [
  "unauthorized",
  "forbidden",
  "rate_limited",
  "unknown_facade_op",
  "facade_op_failed",
  "not_found",
  "validation_error",
] as const;

/** Options for one connection's MCP bridge. */
export interface McpOverAcpOptions {
  /**
   * Supplies the current authenticated facade context, or null when the
   * connection has no principal. Called PER request — never cached — so a
   * revoked or switched identity takes effect immediately.
   */
  context: () => FacadeContext | null;
  /** Registry override; the process-wide facade singleton is the default. */
  registry?: FacadeRegistry;
}

/** Narrow an unknown value to a plain record, or null. */
function asRecord(value: unknown,): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : null;
}

/** MCP text content: one JSON string, never raw handler text on failure. */
function textContent(value: unknown,): { type: "text"; text: string } {
  const serialized = safeJsonStringify(value ?? null,);
  return { type: "text", text: serialized.ok ? serialized.value : "null", };
}

/**
 * Replace a failed op's JSON body with a fixed shape: handler messages may
 * carry provider text or paths and are never returned to the caller.
 */
function redactFailure(json: unknown, status: number,): Record<string, unknown> {
  const code = asRecord(json,)?.error;
  return {
    error: typeof code === "string" && (ERROR_CODES as readonly string[]).includes(code,)
      ? code
      : "facade_error",
    message: `facade op refused (status ${status})`,
  };
}

/**
 * One connection's MCP-over-ACP bridge.
 * @throws {JsonRpcRequestError} on malformed params, no context, unknown method/tool
 */
export class McpOverAcpBridge {
  private readonly opts: McpOverAcpOptions;

  /** @param options - context supplier and optional registry override */
  constructor(options: McpOverAcpOptions,) {
    this.opts = options;
  }

  /**
   * Serve one server-originated `mcp/*` request.
   * @param method - allowlisted wire method
   * @param params - raw request params
   * @returns the MCP-shaped result payload
   * @throws {JsonRpcRequestError} on invalid params, missing identity or unknown method/tool
   */
  async handle(method: string, params: unknown,): Promise<unknown> {
    // Allowlist is enforced here too: generic-acp delegates only these names,
    // but a direct caller must not gain a wider surface.
    if (!isMcpAcpMethod(method,)) {
      throw new JsonRpcRequestError("unknown MCP method", -32601,);
    }

    if (method === "mcp/ping") { return {}; }

    const ctx = this.opts.context();
    if (!ctx) { throw new JsonRpcRequestError("no authenticated facade context", NO_CONTEXT,); }

    const registry = this.opts.registry ?? await this.defaultRegistry(ctx,);

    if (method === "mcp/list_tools") { return this.listTools(registry,); }
    return this.callTool({ registry, ctx, params, },);
  }

  /**
   * The process-wide facade registry, loaded only for a connection that
   * actually serves MCP calls. No second registry is created here.
   * @throws {JsonRpcRequestError} when the registry cannot be resolved
   */
  private async defaultRegistry(ctx: FacadeContext,): Promise<FacadeRegistry> {
    try {
      const { getFacadeRegistry, } = await import("../loop-lore-facade/instance");
      return getFacadeRegistry({ database: ctx.database, config: ctx.config, },);
    } catch {
      throw new JsonRpcRequestError("facade registry unavailable", FAILED,);
    }
  }

  /** Discovery: the registry's manifest is the single source of tools. */
  private listTools(registry: FacadeRegistry,) {
    return {
      tools: registry.manifest().map((entry,) => {
        const op = registry.resolve(entry.name,);
        return {
          name: entry.name,
          description: entry.description,
          inputSchema: op?.bodySchema ?? { type: "object", additionalProperties: true, },
          ...(op?.annotations === undefined ? {} : { annotations: op.annotations, }),
          ...(op?.outputSchema === undefined ? {} : { outputSchema: op.outputSchema, }),
        };
      },),
    };
  }

  /**
   * Execute one facade op under the supplied authenticated context.
   * @throws {JsonRpcRequestError} on malformed params or an unknown tool
   */
  private async callTool(input: {
    registry: FacadeRegistry;
    ctx: FacadeContext;
    params: unknown;
  },): Promise<Record<string, unknown>> {
    const { registry, ctx, params, } = input;
    const request = asRecord(params,);
    const name = request?.name;
    if (typeof name !== "string" || name === "" || name.length > MAX_TOOL_NAME_CHARS) {
      throw new JsonRpcRequestError("mcp/call_tool requires a tool name", -32602,);
    }

    if (registry.resolve(name,) === undefined) {
      throw new JsonRpcRequestError("unknown tool", -32602,);
    }

    const args = request?.arguments ?? {};
    const serialized = safeJsonStringify(args,);
    if (!serialized.ok || serialized.value.length > MAX_ARGS_BYTES) {
      throw new JsonRpcRequestError("mcp/call_tool invalid arguments", -32602,);
    }

    const result = await runFacadeOp(registry, ctx, name, args,);
    log()?.info("mcp facade op", { status: result.status, ok: result.ok, },);

    if (!result.ok) {
      return { content: [textContent(redactFailure(result.json, result.status,),),], isError: true, };
    }

    const structured = asRecord(result.json,);
    return {
      content: [textContent(result.json,),],
      ...(structured === null ? {} : { structuredContent: structured, }),
    };
  }
}
