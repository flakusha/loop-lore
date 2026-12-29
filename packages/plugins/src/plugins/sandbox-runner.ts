// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * P2.1 subprocess sandbox runner for untrusted community plugin tools.
 *
 * Runs a tool handler in a throwaway Bun subprocess (not a worker thread) with
 * JSON-safe RPC over stdin/stdout. Security boundaries: env is empty (no
 * inherited secrets), no db handle, no host fs API objects passed; only the
 * JSON-safe bridge context (actorId, chatId, narrow capabilities). Timeout
 * kills the subprocess.
 *
 * P2.2: while a tool runs, the child may emit `type:"rpc"` capability calls on
 * stdout and the host replies with `type:"rpc_result"` on stdin. Ops are
 * validated against an explicit allowlist (default deny).
 *
 * This is an additive spike alongside worker-host. Default mode preserves the
 * existing worker-thread path; switch with {@link setCommunitySandboxMode}.
 */

import { basename, } from "node:path";
import { getChildLogger, } from "../../../../src/logger";
import { jsonStringifyOr, } from "../../../../src/utils";
import { asSandboxRpcCall, dispatchSandboxRpc, } from "./sandbox-rpc";
import type { ToolDefinition, ToolExecutionContext, ToolResult, } from "./types";
import type { ToolOwner, } from "./worker-host";

/** Where community tool isolation runs. Default "worker" preserves existing behavior. */
export type CommunitySandboxMode = "worker" | "subprocess";

let communitySandboxMode: CommunitySandboxMode = "worker";

/** Current community sandbox mode (default: worker). */
export function getCommunitySandboxMode(): CommunitySandboxMode {
  return communitySandboxMode;
}

/** Opt-in switch for P2.1: route community tool isolation through subprocess. */
export function setCommunitySandboxMode(mode: CommunitySandboxMode,): void {
  communitySandboxMode = mode;
}

/** True when community tools should use the subprocess runner. */
export function communitySandboxUsesSubprocess(): boolean {
  return communitySandboxMode === "subprocess";
}

/** JSON-safe subprocess request. `kind` leaves room for route/onLoad later. */
export interface SandboxToolRequest {
  v: 1;
  kind: "tool";
  toolName: string;
  directory: string;
  params: Record<string, unknown>;
  context: { actorId: string; chatId: string; };
}

/** JSON-safe subprocess response. */
export type SandboxToolResponse =
  | { v: 1; ok: true; result: ToolResult; }
  | { v: 1; ok: false; error: string; };

/** Inputs for {@link runSandboxedTool}. Same shape as worker-host for drop-in use. */
export interface RunSandboxedToolOptions {
  readonly tool: ToolDefinition;
  readonly owner: ToolOwner;
  readonly params: Record<string, unknown>;
  readonly ctx?: ToolExecutionContext;
  readonly timeoutMs: number;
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
    result.metadata = candidate.metadata as Record<string, unknown>;
  }
  return result;
}

function asResponse(value: unknown,): SandboxToolResponse | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value,)) { return undefined; }
  const candidate = value as { ok?: unknown; error?: unknown; result?: unknown; type?: unknown; };
  // RPC calls are handled separately; never treat them as final responses.
  if (candidate.type === "rpc") { return undefined; }
  if (candidate.ok === false && typeof candidate.error === "string") {
    return { v: 1, ok: false, error: candidate.error, };
  }
  if (candidate.ok === true) {
    const result = cleanResult(candidate.result,);
    if (result) { return { v: 1, ok: true, result, }; }
  }
  return undefined;
}

/**
 * Run one tool in a throwaway subprocess. Timeout kills the process; no
 * subprocess is ever reused. Never throws.
 * @param options - Tool, owner, params, optional context and timeout
 */
export async function runSandboxedTool(options: RunSandboxedToolOptions,): Promise<ToolResult> {
  const { tool, owner, params, ctx, timeoutMs, } = options;
  if (!owner.directory) {
    return errorResult(tool.name, "sandboxed tool has no plugin directory",);
  }

  const request: SandboxToolRequest = {
    v: 1,
    kind: "tool",
    toolName: tool.name,
    directory: owner.directory,
    params,
    context: { actorId: ctx?.actorId ?? "", chatId: ctx?.chatId ?? "", },
  };

  let proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  try {
    proc = Bun.spawn([process.execPath, new URL("./sandbox-runner-child.ts", import.meta.url,).pathname,], {
      env: {},
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    },);
  } catch (error) {
    return errorResult(tool.name, `sandbox spawn failed: ${asMessage(error,)}`,);
  }

  const pluginName = basename(owner.directory,);
  const { promise, resolve, } = Promise.withResolvers<ToolResult>();
  let settled = false;
  const finish = (result: ToolResult,): void => {
    if (settled) { return; }
    settled = true;
    clearTimeout(timer,);
    try { proc.stdin.end(); } catch { /* already closed */ }
    try { proc.kill("SIGKILL",); } catch { /* already exited */ }
    resolve(result,);
  };

  const timer = setTimeout(() => {
    getChildLogger("plugin-sandbox",)?.warn("sandboxed tool timed out", {
      tool: tool.name, timeoutMs,
    },);
    finish(errorResult(tool.name, `timed out after ${timeoutMs}ms`,),);
  }, timeoutMs,);
  timer.unref?.();

  // Drain stderr so a noisy child cannot block on a full pipe.
  void new Response(proc.stderr,).text().catch(() => "",);

  const handleLine = (line: string,): void => {
    if (settled) { return; }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line,);
    } catch (error) {
      finish(errorResult(tool.name, `invalid sandbox response: ${asMessage(error,)}`,),);
      return;
    }

    const rpc = asSandboxRpcCall(parsed,);
    if (rpc) {
      void dispatchSandboxRpc(rpc, { pluginName, toolName: tool.name, },).then((res,) => {
        if (settled) { return; }
        try {
          proc.stdin.write(JSON.stringify(res,) + "\n",);
        } catch {
          // Child gone; exit handler will settle if needed.
        }
      },).catch(() => {
        // Dispatcher should not throw, but never crash the host.
      },);
      return;
    }

    const response = asResponse(parsed,);
    if (!response) {
      // Ignore unknown non-final lines rather than killing the tool mid-flight.
      return;
    }
    finish(response.ok
      ? cleanResult(response.result,) ?? errorResult(tool.name, "invalid sandbox result",)
      : errorResult(tool.name, response.error,),);
  };

  const pumpStdout = async (): Promise<void> => {
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const { value, done, } = await reader.read();
        if (done) { break; }
        buf += decoder.decode(value, { stream: true, },);
        let idx = buf.indexOf("\n",);
        while (idx >= 0) {
          const line = buf.slice(0, idx,).trim();
          buf = buf.slice(idx + 1,);
          if (line) { handleLine(line,); }
          if (settled) { return; }
          idx = buf.indexOf("\n",);
        }
      }
      buf += decoder.decode();
      const tail = buf.trim();
      if (tail && !settled) { handleLine(tail,); }
    } finally {
      reader.releaseLock();
    }
  };

  void pumpStdout().catch((error: unknown,) => {
    finish(errorResult(tool.name, asMessage(error,),),);
  },);

  void proc.exited.then(() => {
    finish(errorResult(tool.name, "sandbox exited before returning a result",),);
  },).catch(() => undefined,);

  try {
    // Keep stdin open so the host can send RPC responses while the tool runs.
    proc.stdin.write(JSON.stringify(request,) + "\n",);
  } catch (error) {
    finish(errorResult(tool.name, `sandbox request failed: ${asMessage(error,)}`,),);
  }

  return promise;
}
