// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * P2.1 subprocess sandbox runner for untrusted community plugin tools.
 *
 * Runs a tool handler in a throwaway Bun subprocess (not a worker thread) with
 * JSON-safe RPC over stdin/stdout. Security boundaries: env is empty (no
 * inherited secrets), no db handle, no host fs API objects passed; only the
 * JSON-safe bridge context (actorId, chatId). Timeout kills the subprocess.
 *
 * This is an additive spike alongside worker-host. Default mode preserves the
 * existing worker-thread path; switch with {@link setCommunitySandboxMode}.
 */

import { getChildLogger, } from "../../../../src/logger";
import { jsonStringifyOr, } from "../../../../src/utils";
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
  const candidate = value as { ok?: unknown; error?: unknown; result?: unknown; };
  if (candidate.ok === false && typeof candidate.error === "string") {
    return { v: 1, ok: false, error: candidate.error, };
  }
  if (candidate.ok === true) {
    const result = cleanResult(candidate.result,);
    if (result) { return { v: 1, ok: true, result, }; }
  }
  return undefined;
}

function parseResponseLine(out: string,): unknown {
  const line = out.trim().split("\n",).filter((l,) => l.trim().length > 0,).at(-1,);
  if (!line) { return undefined; }
  return JSON.parse(line,) as unknown;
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

  const { promise, resolve, } = Promise.withResolvers<ToolResult>();
  let settled = false;
  const finish = (result: ToolResult,): void => {
    if (settled) { return; }
    settled = true;
    clearTimeout(timer,);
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

  const stdoutPromise = new Response(proc.stdout,).text()
    .then((out,) => {
      let parsed: unknown;
      try {
        parsed = parseResponseLine(out,);
      } catch (error) {
        finish(errorResult(tool.name, `invalid sandbox response: ${asMessage(error,)}`,),);
        return;
      }
      const response = asResponse(parsed,);
      if (!response) {
        finish(errorResult(tool.name, "invalid sandbox response",),);
        return;
      }
      finish(response.ok
        ? cleanResult(response.result,) ?? errorResult(tool.name, "invalid sandbox result",)
        : errorResult(tool.name, response.error,),);
    },)
    .catch((error: unknown,) => {
      finish(errorResult(tool.name, asMessage(error,),),);
    },);

  void proc.exited.then(() => {
    // If stdout parsing already finished, this is a no-op.
    void stdoutPromise.catch(() => undefined,);
    finish(errorResult(tool.name, "sandbox exited before returning a result",),);
  },).catch(() => undefined,);

  try {
    proc.stdin.write(JSON.stringify(request,) + "\n",);
    await proc.stdin.end();
  } catch (error) {
    finish(errorResult(tool.name, `sandbox request failed: ${asMessage(error,)}`,),);
  }

  return promise;
}
