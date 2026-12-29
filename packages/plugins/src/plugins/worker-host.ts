// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Worker-thread host for untrusted plugin tools.
 *
 * The host records each tool origin at registration, then runs community
 * tools (and opt-in local tools) in a fresh worker with empty env. Only JSON
 * values cross: the handler bridge holds allowlisted identity fields, never
 * a db handle, process, fs, network or credentials. This is a thread, not an
 * OS-process boundary: plugin code still shares host I/O, so a plugin that
 * imports node:fs itself is not stopped.
 *
 * @module plugin-worker-host
 */

import { join, } from "node:path";
import { isMainThread, parentPort, Worker, } from "node:worker_threads";
import { getChildLogger, } from "../../../../src/logger";
import { jsonStringifyOr, } from "../../../../src/utils";
import { registry, } from "./registry";
import { toolIsolationFor, } from "./tool-policy";
import type { PluginOrigin, ToolDefinition, ToolExecutionContext, ToolResult, } from "./types";
import { getDeclaredSandboxTools, } from "./manifest-records";

/** Origin tag captured at registration; directory holds plugin.ts. */
export interface ToolOwner {
  readonly origin: PluginOrigin;
  readonly directory?: string;
  readonly isolateTools?: boolean;
  readonly declaredToolIds?: readonly string[];
}

/** JSON-serializable worker input. No functions, db handles or env. */
export interface WorkerToolRequest {
  readonly toolName: string;
  readonly directory: string;
  readonly params: Record<string, unknown>;
  readonly context: { readonly actorId: string; readonly chatId: string; };
}

/** Boundary response. Errors are strings only, never host objects. */
export type WorkerToolResponse =
  | { readonly ok: true; readonly result: ToolResult; }
  | { readonly ok: false; readonly error: string; };

/** Inputs for {@link runIsolatedTool}. */
export interface RunIsolatedToolOptions {
  readonly tool: ToolDefinition;
  readonly owner: ToolOwner;
  readonly params: Record<string, unknown>;
  readonly ctx?: ToolExecutionContext;
  readonly timeoutMs: number;
}

const owners = new WeakMap<ToolDefinition, ToolOwner>();
let trackingInstalled = false;

/**
 * Tag tools at the single registration choke point. Called once by the
 * executor; wrapping after other imports still precedes every runtime
 * addTools call, so manifest and onLoad tools are tagged alike.
 */
export function installToolOriginTracking(): void {
  if (trackingInstalled) { return; }
  trackingInstalled = true;
  const addTools = registry.addTools.bind(registry,);
  registry.addTools = (pluginName, defs,) => {
    addTools(pluginName, defs,);
    const plugin = registry.getPlugin(pluginName,);
    const owner: ToolOwner = {
      origin: plugin?.origin ?? "core",
      ...(plugin?.directory ? { directory: plugin.directory, } : {}),
      ...(plugin ? { isolateTools: plugin.manifest.isolateTools === true, } : {}),
      ...(plugin ? { declaredToolIds: getDeclaredSandboxTools(plugin.manifest,), } : {}),
    };
    for (const def of defs) { owners.set(def, owner,); }
  };
}

/** The origin recorded for a tool definition, if it was registered. */
export function getToolOwner(tool: ToolDefinition,): ToolOwner | undefined {
  const tagged = owners.get(tool,);
  if (tagged) { return tagged; }
  // Loader-only imports can register before the executor hook is installed;
  // manifest declarations still identify their origin by identity or name.
  for (const plugin of registry.listPlugins()) {
    if (plugin.manifest.tools?.some((candidate,) => candidate === tool || candidate.name === tool.name,)) {
      return {
        origin: plugin.origin,
        directory: plugin.directory,
        isolateTools: plugin.manifest.isolateTools === true,
        declaredToolIds: getDeclaredSandboxTools(plugin.manifest,),
      };
    }
  }
  return undefined;
}

/** Whether this tool must leave the in-process path. */
export function needsWorker(owner: ToolOwner,): boolean {
  return toolIsolationFor(owner,) === "worker";
}

function errorResult(toolName: string, reason: string,): ToolResult {
  return {
    content: jsonStringifyOr({ error: `Tool "${toolName}" ${reason}`, },),
    isError: true,
  };
}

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
    result.metadata = candidate.metadata;
  }
  return result;
}

function asResponse(value: unknown,): WorkerToolResponse | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return undefined; }
  const candidate = value as { ok?: unknown; error?: unknown; result?: unknown; };
  if (candidate.ok === false && typeof candidate.error === "string") {
    return { ok: false, error: candidate.error, };
  }
  if (candidate.ok === true) {
    const result = cleanResult(candidate.result,);
    if (result) { return { ok: true, result, }; }
  }
  return undefined;
}

/**
 * Run one tool in a throwaway worker. A timeout terminates the worker even
 * when the handler ignores cancellation; no worker is ever reused.
 * @param options - Tool, owner, params, optional context and timeout
 * @returns The handler result or an isError result; never throws
 */
export function runIsolatedTool(options: RunIsolatedToolOptions,): Promise<ToolResult> {
  const { tool, owner, params, ctx, timeoutMs, } = options;
  if (!owner.directory) {
    return Promise.resolve(errorResult(tool.name, "isolated tool has no plugin directory",),);
  }

  const request: WorkerToolRequest = {
    toolName: tool.name,
    directory: owner.directory,
    params,
    context: { actorId: ctx?.actorId ?? "", chatId: ctx?.chatId ?? "", },
  };
  const worker = new Worker(new URL("./worker-host.ts", import.meta.url,).pathname, {
    env: {},
  },);
  worker.unref();

  const { promise, resolve, } = Promise.withResolvers<ToolResult>();
  let settled = false;
  const finish = (result: ToolResult,): void => {
    if (settled) { return; }
    settled = true;
    clearTimeout(timer,);
    void Promise.resolve(worker.terminate(),).catch(() => undefined,);
    resolve(result,);
  };
  const timer = setTimeout(() => {
    getChildLogger("plugin-worker",)?.warn("isolated tool timed out", {
      tool: tool.name, timeoutMs,
    },);
    finish(errorResult(tool.name, `timed out after ${timeoutMs}ms`,),);
  }, timeoutMs,);

  worker.on("message", (message: unknown,) => {
    const response = asResponse(message,);
    if (!response) { finish(errorResult(tool.name, "invalid worker response",),); return; }
    finish(response.ok ? cleanResult(response.result,) ?? errorResult(tool.name, "invalid worker result",) : errorResult(tool.name, response.error,),);
  },);
  worker.on("error", (error: Error,) => { finish(errorResult(tool.name, asMessage(error,),),); },);
  worker.on("exit", () => { finish(errorResult(tool.name, "worker exited before returning a result",),); },);
  try {
    worker.postMessage(request,);
  } catch (error) {
    finish(errorResult(tool.name, asMessage(error,),),);
  }
  return promise;
}

// ── Worker side ──────────────────────────────────────────────

function asRequest(value: unknown,): WorkerToolRequest | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return undefined; }
  const candidate = value as Partial<WorkerToolRequest>;
  const context = candidate.context as Partial<WorkerToolRequest["context"]> | undefined;
  if (typeof candidate.toolName !== "string" || typeof candidate.directory !== "string") { return undefined; }
  if (typeof candidate.params !== "object" || candidate.params === null || Array.isArray(candidate.params,)) { return undefined; }
  if (typeof context !== "object" || context === null || typeof context.actorId !== "string" || typeof context.chatId !== "string") {
    return undefined;
  }
  return {
    toolName: candidate.toolName,
    directory: candidate.directory,
    params: candidate.params as Record<string, unknown>,
    context: { actorId: context.actorId, chatId: context.chatId, },
  };
}

async function loadHandler(request: WorkerToolRequest,): Promise<ToolDefinition["handler"]> {
  // Runtime-selected plugin entry point: no static specifier exists here.
  const entry = join(request.directory, "plugin.ts",);
  const mod = (await import(/* @vite-ignore */ entry,)) as {
    plugin?: { tools?: ToolDefinition[]; };
  };
  const tool = mod.plugin?.tools?.find((def,) => def.name === request.toolName,);
  if (!tool) { throw new Error(`Tool "${request.toolName}" not found in isolated plugin`,); }
  return tool.handler;
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  port.on("message", (message: unknown,) => {
    void (async () => {
      const request = asRequest(message,);
      if (!request) {
        port.postMessage({ ok: false, error: "invalid worker request", } satisfies WorkerToolResponse,);
        return;
      }
      try {
        const handler = await loadHandler(request,);
        // The assertion is the boundary: only these two fields exist at
        // runtime. No db, process, env, fs, network or signal is passed.
        const bridge = {
          actorId: request.context.actorId,
          chatId: request.context.chatId,
        } as ToolExecutionContext;
        const result = cleanResult(await handler(request.params, bridge,),);
        if (!result) { throw new Error("tool returned an invalid result",); }
        port.postMessage({ ok: true, result, } satisfies WorkerToolResponse,);
      } catch (error) {
        port.postMessage({ ok: false, error: asMessage(error,), } satisfies WorkerToolResponse,);
      }
    })();
  });
}
