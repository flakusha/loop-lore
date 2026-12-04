// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * mcp-instance-adapter.ts — generic MCP-level backend seam for shared tools.
 *
 * Contract: the backend (e.g. Serena) is reached as an MCP server through the
 * repo's existing MCP client/bridge pattern — no API-level runtime embedding,
 * no vendoring, no per-agent process. One shared client per canonical
 * root + HEAD + toolchain + principal: the injected registry owns that key's
 * lifecycle, and a WeakMap keyed by the registry instance gives each key
 * exactly one client. Credentials and unsaved buffers stay with the caller;
 * only HEAD/saved content is shared and no open-document map is carried here.
 *
 * ponytail: API-level embedding is deferred — add it only if MCP cannot expose
 * a required capability. All side effects are injected: nothing spawns a
 * process, opens a socket or starts a timer.
 */
import { jsonStringifyOr, } from "../utils";
import {
  type AcquireParams,
  type InstanceKey,
  type InstanceRegistry,
  type RegistryError,
} from "./instance-registry";

// Tool descriptions embed these strings; verbose backend output must not blow
// the assistant's prompt budget. Change only with measurement.
const DEFAULT_MAX_RESULTS = 8;
const DEFAULT_MAX_CHARS = 2_000;

/** Small MCP client surface the adapter needs; `close` is caller-owned. */
export interface McpBackendClient {
  callTool(name: string, args: Record<string, unknown>,): Promise<unknown>;
  /** Mirrors the MCP client shape; never called per query (client is shared). */
  close?(): Promise<void>;
}

/** The four key components plus the allowlisted tool and its arguments. */
export interface McpQueryParams extends AcquireParams {
  tool: string;
  args: Record<string, unknown>;
}

/** Registry codes pass through; adapter codes are additive. */
export type McpAdapterErrorCode =
  | "tool_denied"
  | "connect_failed"
  | "call_failed"
  | RegistryError["code"];

export interface McpAdapterError {
  code: McpAdapterErrorCode;
  message: string;
}

/** Bounded success: items and per-item text are capped by adapter options. */
export interface McpQuerySuccess {
  ok: true;
  items: readonly string[];
  /** True when an item was truncated or surplus items were dropped. */
  truncated: boolean;
  /** Backend's own isError flag, passed through for the caller to act on. */
  isError: boolean;
}

export interface McpQueryFailure {
  ok: false;
  error: McpAdapterError;
}

export type McpQueryResult = McpQuerySuccess | McpQueryFailure;

export interface McpInstanceAdapterOptions<T extends object,> {
  /** Shared, refcounted per-key registry; the adapter never builds one. */
  registry: InstanceRegistry<T>;
  /** Injected MCP client factory; called at most once per registry instance. */
  connect: (key: InstanceKey,) => McpBackendClient | Promise<McpBackendClient>;
  /** Explicit tool allowlist — no backend tool name is assumed here. */
  allowedTools: readonly string[];
  /** Maximum text items returned (default 8). */
  maxResults?: number;
  /** Maximum characters per item (default 2000). */
  maxChars?: number;
}

export interface McpInstanceAdapter {
  query(params: McpQueryParams,): Promise<McpQueryResult>;
}

function errorResult(code: McpAdapterErrorCode, message: string,): McpQueryFailure {
  return { ok: false, error: { code, message, }, };
}

/** Narrow an unknown object without trusting its prototype. */
function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/** Convert an MCP `tools/call` result into a bounded, typed success value. */
function boundedItems(
  raw: unknown,
  maxResults: number,
  maxChars: number,
): McpQuerySuccess {
  const record = asRecord(raw,);
  const content = Array.isArray(record?.content,) ? record.content : [];
  const items: string[] = [];
  let truncated = false;
  for (const block of content) {
    if (items.length >= maxResults) {
      truncated = true;
      break;
    }

    const part = asRecord(block,);
    const text = part?.type === "text" && typeof part.text === "string"
      ? part.text
      : jsonStringifyOr(block,);

    if (text.length > maxChars) {
      truncated = true;
      items.push(text.slice(0, maxChars,),);
    } else {
      items.push(text,);
    }
  }

  if (items.length === 0) {
    const fallback = jsonStringifyOr(raw,);
    if (fallback.length > maxChars) {
      truncated = true;
      items.push(fallback.slice(0, maxChars,),);
    } else {
      items.push(fallback,);
    }
  }

  return { ok: true, items, truncated, isError: record?.isError === true, };
}

/**
 * Build the MCP-level adapter over an existing instance registry.
 * @returns a `query` that leases one shared client per key; refusals are values
 */
export function createMcpInstanceAdapter<T extends object,>(
  options: McpInstanceAdapterOptions<T>,
): McpInstanceAdapter {
  const allowed = new Set(options.allowedTools,);
  const maxResults = Math.max(1, options.maxResults ?? DEFAULT_MAX_RESULTS,);
  const maxChars = Math.max(1, options.maxChars ?? DEFAULT_MAX_CHARS,);
  const clients = new WeakMap<T, Promise<McpBackendClient>>();

  return {
    async query(params: McpQueryParams,): Promise<McpQueryResult> {
      // Fail before acquiring: a denied tool never touches the client.
      if (!allowed.has(params.tool,)) {
        return errorResult("tool_denied", `MCP tool "${params.tool}" is not allowlisted`,);
      }

      const acquired = await options.registry.acquire({
        root: params.root,
        head: params.head,
        toolchain: params.toolchain,
        principal: params.principal,
      },);

      if (!acquired.ok) {
        return errorResult(acquired.error.code, acquired.error.message,);
      }

      const lease = acquired.lease;
      try {
        let pending = clients.get(lease.instance,);
        if (pending === undefined) {
          const key = lease.key;
          pending = Promise.resolve().then(() => options.connect(key,));
          clients.set(lease.instance, pending,);
        }

        let client: McpBackendClient;
        try {
          client = await pending;
        } catch (error) {
          clients.delete(lease.instance,);
          return errorResult("connect_failed", error instanceof Error ? error.message : String(error,),);
        }

        let raw: unknown;
        try {
          raw = await client.callTool(params.tool, params.args,);
        } catch (error) {
          return errorResult("call_failed", error instanceof Error ? error.message : String(error,),);
        }

        return boundedItems(raw, maxResults, maxChars,);
      } finally {
        lease.dispose();
      }
    },
  };
}
