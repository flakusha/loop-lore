// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/mcp/server.ts - the MCP PROTOCOL LAYER
// (@modelcontextprotocol/sdk `Server`) over the facade op registry
// (TASK-MCP-BRIDGE: tools/list + tools/call).
//
// SINGLE SOURCE OF TRUTH: tools derive from registry.manifest() (+ resolve()
// for bodySchema); execution is runFacadeOp with a FacadeContext the HTTP
// layer builds from the AUTHENTICATED principal - never from the RPC body.
// The SDK owns the wire protocol: version negotiation (a requested revision
// the SDK does not support - e.g. one newer than its LATEST - answers the
// SDK's latest per the spec's downgrade rule), initialize/ping handling, and
// the JSON-RPC envelope/error codes (handler-thrown McpError.code propagates
// into the error envelope).
//
// STATELESS by slice decision: a fresh Server graph is built per payload and
// no session ids exist - initialize-per-request is tolerated.

import { Server, } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { formatMessagesMarkdown, } from "../../../routes/chat-export/format";
import type { MessageData, } from "../../../routes/chat-export/types";
import { safeJsonStringify, } from "../../../utils";
import { type FacadeRegistry, runFacadeOp, } from "../registry";
import type { FacadeContext, } from "../types";

export const MCP_SERVER_NAME = "loop-lore-facade";

/** Deps bound per HTTP payload (the facade context carries the principal). */
export interface McpServerDeps {
  registry: FacadeRegistry;
  version: string;
  ctx: FacadeContext;
}

function textContent(value: unknown,): { type: "text"; text: string } {
  const serialized = safeJsonStringify(value ?? null,);
  return { type: "text", text: serialized.ok ? serialized.value : "null", };
}

/** Explicit-format values that select the markdown text rendering. */
function isMarkdownFormat(value: unknown,): boolean {
  return value === "markdown" || value === "md";
}

function asMessageData(rows: unknown[],): MessageData[] | null {
  const out: MessageData[] = [];

  for (const row of rows) {
    if (typeof row !== "object" || row === null) { return null; }
    const rec = row as Record<string, unknown>;
    if (typeof rec.content !== "string") { return null; }
    out.push({
      id: String(rec.id ?? "",),
      content: rec.content,
      role: String(rec.role ?? "",),
      created_at: String(rec.created_at ?? "",),
      display_name: typeof rec.display_name === "string" ? rec.display_name : null,
      model_id: null,
      token_count_total: null,
    },);
  }

  return out;
}

/**
 * Markdown text rendering for `format: "markdown"` tool calls (MCP has no
 * Accept header — the explicit arg is the only signal). Message-shaped
 * results reuse the export formatter body; a bare string passes through;
 * everything else falls back to pretty JSON text (still a text block).
 * @param value - the op result json
 * @returns markdown (or JSON-fallback) text
 */
function markdownText(value: unknown,): string {
  if (typeof value === "string") { return value; }

  const rows = Array.isArray(value,)
    ? value
    : (typeof value === "object" && value !== null && Array.isArray((value as Record<string, unknown>).data,)
      ? (value as Record<string, unknown>).data as unknown[]
      : null);

  if (rows !== null) {
    const messages = asMessageData(rows,);
    if (messages !== null) { return formatMessagesMarkdown(messages,); }
  }

  if (typeof value === "object" && value !== null && typeof (value as Record<string, unknown>).content === "string") {
    return (value as Record<string, unknown>).content as string;
  }

  const serialized = safeJsonStringify(value ?? null, 2,);
  return serialized.ok ? serialized.value : "null";
}

/**
 * Build the SDK MCP server over a facade registry + per-payload context.
 * @param deps - registry (single source of truth), app version for
 *   serverInfo, and the authenticated facade context for this payload
 * @returns a connect-ready SDK Server instance
 */
export function buildMcpServer(deps: McpServerDeps,): Server {
  const { registry, ctx, } = deps;

  const server = new Server(
    { name: MCP_SERVER_NAME, version: deps.version, },
    { capabilities: { tools: { listChanged: false, }, }, },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: registry.manifest().map((entry,) => {
      const op = registry.resolve(entry.name,);
      const schema = op?.bodySchema;

      return {
        name: entry.name,
        description: schema === undefined
          // Permissive-schema note: ops without a declared body schema accept
          // any JSON object (each handler validates authoritatively).
          ? `${entry.description} (input: any JSON object)`
          : entry.description,
        // Every tool advertises the transport-level `format` arg alongside
        // its op schema (object schemas only; permissive ops already allow it).
        inputSchema: schema !== undefined && schema.type === "object"
          ? {
            ...schema,
            properties: {
              ...(schema.properties ?? {}),
              format: {
                type: "string",
                enum: ["markdown", "md",],
                description: "Render the text content as markdown instead of JSON.",
              },
            },
          }
          : (schema ?? {
            type: "object",
            additionalProperties: true,
            properties: {
              format: {
                type: "string",
                enum: ["markdown", "md",],
                description: "Render the text content as markdown instead of JSON.",
              },
            },
          }),
        // Behaviour hints + output schema are OPTIONAL per the spec; an op
        // without them is emitted exactly as before.
        ...(op?.annotations === undefined ? {} : { annotations: op.annotations, }),
        ...(op?.outputSchema === undefined ? {} : { outputSchema: op.outputSchema, }),
      };
    },),
  }),);

  server.setRequestHandler(CallToolRequestSchema, async (request,) => {
    const { name, arguments: args = {}, } = request.params;

    if (registry.resolve(name,) === undefined) {
      throw new McpError(ErrorCode.InvalidParams, `unknown tool "${name}"`,);
    }

    // Explicit markdown parity: `format` is a transport arg, never an op
    // arg — strip it before dispatch so strict op body schemas never see it.
    const { format: formatArg, ...opArgs } = args as Record<string, unknown>;
    const wantMarkdown = isMarkdownFormat(formatArg,);

    const result = await runFacadeOp(registry, ctx, name, opArgs,);

    if (!result.ok) {
      return { content: [textContent(result.json,),], isError: true, };
    }

    if (wantMarkdown) {
      return { content: [{ type: "text", text: markdownText(result.json,), },], };
    }

    // structuredContent is object-only per spec; arrays/primitives ride the
    // text content alone.
    //
    // LIMITATION: the low-level SDK Server never validates structuredContent
    // against the op's declared outputSchema (that check lives in the
    // high-level McpServer). Only a client that called tools/list validates
    // the envelope - a client that never listed the tools gets it unchecked.
    const structured = typeof result.json === "object" && result.json !== null
      ? result.json
      : undefined;

    return {
      content: [textContent(result.json,),],
      ...(structured === undefined ? {} : { structuredContent: structured, }),
    };
  },);

  // initialize + ping are served by the SDK itself (negotiation + empty
  // result); no handler registration needed.

  return server;
}
