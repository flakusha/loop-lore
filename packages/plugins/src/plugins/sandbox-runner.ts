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
 * P2.3: per-call stdout/stderr/RPC quotas, a bounded timeout and a concurrency
 * cap. Breaches SIGKILL the child and emit an identifier-only audit warning
 * (tool, plugin, reason, limit — never bodies, prompts or credentials).
 * Residual: no portable OS memory cap (cgroups/rlimits are platform-specific),
 * so a child can still exhaust host RAM; output/timeout/concurrency caps bound
 * the common exhaustion paths.
 *
 * This is an additive spike alongside worker-host. Default mode preserves the
 * existing worker-thread path; switch with {@link setCommunitySandboxMode}.
 */

import { basename, } from "node:path";
import { getChildLogger, } from "@loop-lore/core/logger";
import { jsonStringifyOr, } from "@loop-lore/core/utils/safe-json";
import { asSandboxDeclaredToolIds, } from "./manifest-records";
import { resolveSandboxCallLimits, } from "./sandbox-policy";
import { asSandboxRpcCall, dispatchSandboxRpc, } from "./sandbox-rpc";
import type { RunSandboxedToolOptions, SandboxToolRequest, SandboxToolResponse, } from "./sandbox-types";
import type { ToolResult, } from "./types";

export {
  communitySandboxUsesSubprocess,
  DEFAULT_SANDBOX_QUOTAS,
  getCommunitySandboxMode,
  getSandboxQuotas,
  setCommunitySandboxMode,
  setSandboxQuotas,
} from "./sandbox-policy";
export type {
  CommunitySandboxMode,
  RunSandboxedToolOptions,
  SandboxQuotas,
  SandboxToolRequest,
  SandboxToolResponse,
} from "./sandbox-types";

let activeCalls = 0;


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

/** Read a subprocess pipe up to `maxBytes`, then stop and report a breach. */
async function drainBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  onChunk: (chunk: Uint8Array,) => void,
  onBreach: () => void,
  isSettled: () => boolean,
): Promise<void> {
  const reader = stream.getReader();
  let total = 0;
  try {
    while (!isSettled()) {
      const { value, done, } = await reader.read();
      if (done) { break; }
      total += value.byteLength;
      if (total > maxBytes) { onBreach(); return; }
      onChunk(value,);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* stream already cancelled */ }
  }
}

/**
 * Run one tool in a throwaway subprocess. Timeout or quota breach kills the
 * process; no subprocess is ever reused. Never throws.
 * @param options - Tool, owner, params, optional context, timeout and quotas
 */
export async function runSandboxedTool(options: RunSandboxedToolOptions,): Promise<ToolResult> {
  const { tool, owner, params, ctx, } = options;
  if (!owner.directory) {
    return errorResult(tool.name, "sandboxed tool has no plugin directory",);
  }

  const { quotas, timeoutMs, } = resolveSandboxCallLimits(options.quotas, options.timeoutMs,);
  const pluginName = basename(owner.directory,);
  const audit = (message: string, reason: string, limit: number,): void => {
    getChildLogger("plugin-sandbox",)?.warn(message, {
      tool: tool.name,
      plugin: pluginName,
      reason,
      limit,
    },);
  };

  const declaredIds = asSandboxDeclaredToolIds(options.declaredToolIds ?? owner.declaredToolIds,);
  if (!declaredIds || !declaredIds.includes(tool.name,)) {
    audit("sandbox declaration missing", "undeclared_tool", declaredIds?.length ?? 0,);
    return errorResult(tool.name, "not declared in sandbox manifest",);
  }

  if (activeCalls >= quotas.maxConcurrentCalls) {
    audit("sandbox quota breach", "concurrency_limit", quotas.maxConcurrentCalls,);
    return errorResult(tool.name, `sandbox concurrency limit reached (${quotas.maxConcurrentCalls})`,);
  }
  activeCalls += 1;

  const request: SandboxToolRequest = {
    v: 1,
    kind: "tool",
    toolName: tool.name,
    directory: owner.directory,
    params,
    context: { actorId: ctx?.actorId ?? "", chatId: ctx?.chatId ?? "", },
    declaredToolIds: declaredIds,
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
    activeCalls -= 1;
    return errorResult(tool.name, `sandbox spawn failed: ${asMessage(error,)}`,);
  }

  const { promise, resolve, } = Promise.withResolvers<ToolResult>();
  let settled = false;
  let permitHeld = true;
  const finish = (result: ToolResult,): void => {
    if (settled) { return; }
    settled = true;
    if (permitHeld) { permitHeld = false; activeCalls -= 1; }
    clearTimeout(timer,);
    try { proc.stdin.end(); } catch { /* already closed */ }
    try { proc.kill("SIGKILL",); } catch { /* already exited */ }
    resolve(result,);
  };
  const killForQuota = (reason: string, limit: number, message: string,): void => {
    audit("sandbox quota breach", reason, limit,);
    finish(errorResult(tool.name, message,),);
  };

  const timer = setTimeout(() => {
    audit("sandboxed tool timed out", "timeout", timeoutMs,);
    finish(errorResult(tool.name, `timed out after ${timeoutMs}ms`,),);
  }, timeoutMs,);
  timer.unref?.();

  // Drain stderr up to the cap so a noisy child cannot block on a full pipe.
  void drainBounded(
    proc.stderr,
    quotas.maxStderrBytes,
    () => {},
    () => killForQuota(
      "stderr_limit",
      quotas.maxStderrBytes,
      `sandbox stderr exceeded ${quotas.maxStderrBytes} bytes`,
    ),
    () => settled,
  ).catch(() => undefined,);

  let rpcCalls = 0;
  const handleLine = (line: string,): void => {
    if (settled) { return; }
    if (Buffer.byteLength(line, "utf8",) > quotas.maxRpcLineBytes) {
      killForQuota(
        "rpc_line_limit",
        quotas.maxRpcLineBytes,
        `sandbox output line exceeded ${quotas.maxRpcLineBytes} bytes`,
      );
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line,);
    } catch (error) {
      finish(errorResult(tool.name, `invalid sandbox response: ${asMessage(error,)}`,),);
      return;
    }

    const rpc = asSandboxRpcCall(parsed,);
    if (rpc) {
      rpcCalls += 1;
      if (rpcCalls > quotas.maxRpcCalls) {
        killForQuota(
          "rpc_call_limit",
          quotas.maxRpcCalls,
          `sandbox rpc call limit exceeded (${quotas.maxRpcCalls})`,
        );
        return;
      }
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
    const decoder = new TextDecoder();
    let buf = "";
    const onChunk = (chunk: Uint8Array,): void => {
      buf += decoder.decode(chunk, { stream: true, },);
      let idx = buf.indexOf("\n",);
      while (idx >= 0) {
        const line = buf.slice(0, idx,).trim();
        buf = buf.slice(idx + 1,);
        if (line) { handleLine(line,); }
        if (settled) { return; }
        idx = buf.indexOf("\n",);
      }
    };
    await drainBounded(
      proc.stdout,
      quotas.maxStdoutBytes,
      onChunk,
      () => killForQuota(
        "stdout_limit",
        quotas.maxStdoutBytes,
        `sandbox stdout exceeded ${quotas.maxStdoutBytes} bytes`,
      ),
      () => settled,
    );
    buf += decoder.decode();
    const tail = buf.trim();
    if (tail && !settled) { handleLine(tail,); }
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
