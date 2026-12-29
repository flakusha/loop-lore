// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Subprocess entry for the P2.1 sandbox runner.
 *
 * Reads one JSON request from stdin, executes the named plugin tool handler,
 * writes one JSON response to stdout. No host db/fs/env objects are passed;
 * only the JSON-safe bridge context (actorId, chatId, narrow capabilities).
 * Spawned with env: {} and a throwaway process per call.
 *
 * P2.2: while a tool runs, the child may emit `type:"rpc"` capability calls on
 * stdout and read `type:"rpc_result"` replies from stdin (JSON lines). Allowed
 * ops are validated host-side by an explicit allowlist (default deny).
 */

import { join, } from "node:path";
import { asSandboxDeclaredToolIds, } from "./manifest-records";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "./types";
import {
  asSandboxRpcResponse,
  SANDBOX_RPC_VERSION,
  type SandboxCapabilities,
  type SandboxLogLevel,
  type SandboxRpcCall,
  type SandboxRpcOp,
} from "./sandbox-rpc";

interface SandboxToolRequest {
  v?: number;
  kind: "tool";
  toolName: string;
  directory: string;
  params: Record<string, unknown>;
  context: { actorId: string; chatId: string; };
  declaredToolIds?: readonly string[];
}

type SandboxResponse =
  | { v: 1; ok: true; result: ToolResult; }
  | { v: 1; ok: false; error: string; };

function asMessage(error: unknown,): string {
  return error instanceof Error ? error.message : String(error,);
}

function cleanResult(value: unknown,): ToolResult | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return undefined; }
  const candidate = value as Partial<ToolResult>;
  if (typeof candidate.content !== "string") { return undefined; }
  const result: ToolResult = { content: candidate.content, };
  if (candidate.isError === true) { result.isError = true; }
  if (typeof candidate.metadata === "object" && candidate.metadata !== null && !Array.isArray(candidate.metadata,)) {
    result.metadata = candidate.metadata as Record<string, unknown>;
  }
  return result;
}

function asRequest(value: unknown,): SandboxToolRequest | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return undefined; }
  const candidate = value as Partial<SandboxToolRequest>;
  const context = candidate.context as Partial<SandboxToolRequest["context"]> | undefined;
  if (candidate.kind !== "tool") { return undefined; }
  if (typeof candidate.toolName !== "string" || typeof candidate.directory !== "string") { return undefined; }
  const declaredToolIds = asSandboxDeclaredToolIds(candidate.declaredToolIds,);
  if (typeof candidate.params !== "object" || candidate.params === null || Array.isArray(candidate.params,)) { return undefined; }
  if (typeof context !== "object" || context === null || typeof context.actorId !== "string" || typeof context.chatId !== "string") {
    return undefined;
  }
  return {
    v: 1,
    kind: "tool",
    toolName: candidate.toolName,
    directory: candidate.directory,
    params: candidate.params as Record<string, unknown>,
    context: { actorId: context.actorId, chatId: context.chatId, },
    declaredToolIds: declaredToolIds ?? [],
  };
}

async function* readLines(stream: ReadableStream<Uint8Array>,): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { value, done, } = await reader.read();
      if (done) { break; }
      buf += decoder.decode(value, { stream: true, },);
      let idx = buf.indexOf("\n",);
      while (idx >= 0) {
        const line = buf.slice(0, idx,);
        buf = buf.slice(idx + 1,);
        yield line;
        idx = buf.indexOf("\n",);
      }
    }
    buf += decoder.decode();
    if (buf.length > 0) { yield buf; }
  } finally {
    reader.releaseLock();
  }
}

function createSandboxRpcClient(lines: AsyncGenerator<string>,): { capabilities: SandboxCapabilities; } {
  const call = async (op: SandboxRpcOp, args: unknown,): Promise<unknown> => {
    const id = crypto.randomUUID();
    const req: SandboxRpcCall = { v: SANDBOX_RPC_VERSION, type: "rpc", id, op, args, };
    process.stdout.write(JSON.stringify(req,) + "\n",);
    for (;;) {
      const next = await lines.next();
      if (next.done) { throw new Error("sandbox rpc: host closed connection",); }
      const line = next.value.trim();
      if (!line) { continue; }
      let parsed: unknown;
      try {
        parsed = JSON.parse(line,);
      } catch {
        continue;
      }
      const res = asSandboxRpcResponse(parsed,);
      if (!res || res.id !== id) { continue; }
      if (!res.ok) { throw new Error(res.error,); }
      return res.value;
    }
  };

  const capabilities: SandboxCapabilities = {
    log: async (level: SandboxLogLevel, message: string, meta?: Record<string, unknown>,): Promise<void> => {
      await call("log", { level, message, ...(meta ? { meta, } : {}), },);
    },
    ping: async (): Promise<{ pong: true; }> => (await call("ping", {},)) as { pong: true; },
  };
  return { capabilities, };
}

async function loadHandler(request: SandboxToolRequest,): Promise<ToolDefinition["handler"]> {
  const declared = asSandboxDeclaredToolIds(request.declaredToolIds,);
  if (!declared || !declared.includes(request.toolName,)) {
    throw new Error(`Tool "${request.toolName}" is not declared in sandbox manifest`,);
  }
  // Runtime-selected plugin entry point: no static specifier exists here.
  const entry = join(request.directory, "plugin.ts",);
  const mod = (await import(/* @vite-ignore */ entry,)) as {
    plugin?: { tools?: ToolDefinition[]; };
  };
  const tool = mod.plugin?.tools?.find((def,) => def.name === request.toolName,);
  if (!tool) { throw new Error(`Tool "${request.toolName}" not found in sandboxed plugin`,); }
  return tool.handler;
}

function respond(response: SandboxResponse,): void {
  process.stdout.write(JSON.stringify(response,) + "\n",);
}

async function main(): Promise<void> {
  const lines = readLines(Bun.stdin.stream(),);
  const first = await lines.next();
  if (first.done) {
    respond({ v: 1, ok: false, error: "missing sandbox request", },);
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(first.value,);
  } catch (error) {
    respond({ v: 1, ok: false, error: `invalid request JSON: ${asMessage(error,)}`, },);
    return;
  }

  const request = asRequest(parsed,);
  if (!request) {
    respond({ v: 1, ok: false, error: "invalid sandbox request", },);
    return;
  }

  try {
    const handler = await loadHandler(request,);
    const { capabilities, } = createSandboxRpcClient(lines,);
    // The assertion is the boundary: only these fields exist at runtime.
    // No db, process env secrets, host fs handles, network tokens, or signal.
    const bridge = {
      actorId: request.context.actorId,
      chatId: request.context.chatId,
      capabilities,
    } as ToolExecutionContext;
    const result = cleanResult(await handler(request.params, bridge,),);
    if (!result) { throw new Error("tool returned an invalid result",); }
    respond({ v: 1, ok: true, result, },);
  } catch (error) {
    respond({ v: 1, ok: false, error: asMessage(error,) },);
  }
}

void main().finally(() => {
  // Ensure the throwaway process exits even if handler left handles behind.
  process.exit(0);
});
