// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Subprocess entry for the P2.1 sandbox runner.
 *
 * Reads one JSON request from stdin, executes the named plugin tool handler,
 * writes one JSON response to stdout. No host db/fs/env objects are passed;
 * only the JSON-safe bridge context (actorId, chatId). Spawned with env: {}
 * and a throwaway process per call.
 */

import { join, } from "node:path";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "./types";

interface SandboxToolRequest {
  v?: number;
  kind: "tool";
  toolName: string;
  directory: string;
  params: Record<string, unknown>;
  context: { actorId: string; chatId: string; };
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
  };
}

async function loadHandler(request: SandboxToolRequest,): Promise<ToolDefinition["handler"]> {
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
  let raw = "";
  try {
    raw = await Bun.stdin.text();
  } catch (error) {
    respond({ v: 1, ok: false, error: `failed to read stdin: ${asMessage(error,)}`, },);
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw,);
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
    // The assertion is the boundary: only these two fields exist at runtime.
    // No db, process env secrets, host fs handles, network tokens, or signal.
    const bridge = {
      actorId: request.context.actorId,
      chatId: request.context.chatId,
    } as ToolExecutionContext;
    const result = cleanResult(await handler(request.params, bridge,),);
    if (!result) { throw new Error("tool returned an invalid result",); }
    respond({ v: 1, ok: true, result, },);
  } catch (error) {
    respond({ v: 1, ok: false, error: asMessage(error,), },);
  }
}

void main().finally(() => {
  // Ensure the throwaway process exits even if handler left handles behind.
  process.exit(0);
});
