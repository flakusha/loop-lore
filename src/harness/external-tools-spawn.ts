// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * external-tools-spawn.ts — child-process execution core for external tools.
 *
 * Capped stream reads, scoped spawn with timeout/abort escalation, and
 * result shaping. Tool definitions stay in external-tools.ts, which
 * re-exports this module's public surface so existing importers keep working.
 */
import { redactRemoteUrl, } from "../agent/api/remote-redact";
import { scrubEnv, } from "../integrations/harness/env-scrub";
import type { ToolResult, } from "../plugins/types";
import { jsonStringifyOr, } from "../utils";
import { resolveWithinScope, } from "./worktree-scope";

/** Child stdout ceiling; truncation is reported in the tool result metadata. */
export const MAX_EXTERNAL_OUTPUT_BYTES = 64 * 1024;
/** Default child timeout for every external tool. */
export const DEFAULT_TIMEOUT_MS = 20_000;

/** Grace between the SIGTERM and the SIGKILL escalation (and drain wait bound). */
const KILL_GRACE_MS = 250;

/** Minimal structural contract satisfied by `Bun.spawn`. */
export interface ExternalProcess {
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill: (signal?: "SIGTERM" | "SIGKILL",) => void;
}

/** Options passed to the spawn seam. */
export interface ExternalSpawnOptions {
  cmd: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdin: "ignore";
  stdout: "pipe";
  stderr: "pipe";
}

/** Injectable spawn seam; production uses `Bun.spawn`. */
export type ExternalSpawn = (options: ExternalSpawnOptions,) => ExternalProcess;

/** Builder options for the two tool definitions. */
export interface ExternalToolOptions {
  spawn?: ExternalSpawn;
  cwd?: string;
  /** Scoped child env — replaces, never merges with, the server env. */
  env?: NodeJS.ProcessEnv;
  /** Caller's allowed root for the child cwd. */
  allowedRoot?: string;
  /** Explicitly shared worktree root; permits a cwd outside `allowedRoot`. */
  sharedRoot?: string;
  timeoutMs?: number;
}

/**
 * The shared failure result — a structured error, never a throw.
 * @param message - what went wrong
 * @returns an error tool result
 */
export function errorResult(message: string,): ToolResult {
  return { content: jsonStringifyOr({ error: message, },), isError: true, };
}

/** A capped child-stream read: the decoded text plus the truncation flag. */
export interface CappedRead {
  text: string;
  truncated: boolean;
}

/**
 * Read a child stream up to `limit` characters without buffering it whole.
 * @throws when the child stream errors mid-read
 */
export async function readCappedText(stream: ReadableStream<Uint8Array>, limit: number,): Promise<CappedRead> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) {
      text += decoder.decode();
      break;
    }

    text += decoder.decode(value, { stream: true, },);
    if (text.length > limit) {
      await reader.cancel();
      break;
    }
  }

  // The loop only cuts when it exceeds the limit: an output of exactly
  // `limit` characters was not truncated.
  const truncated = text.length > limit;
  const cut = text.slice(0, limit,);
  const last = cut.charCodeAt(cut.length - 1,);
  // A cap landing inside a surrogate pair would leave a lone high surrogate.
  const clean = last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1,) : cut;
  return { text: clean, truncated, };
}

interface ExternalRun {
  code: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  errorMessage?: string;
}

/**
 * Spawn with the caller's cwd/env when scoped, a scrubbed env otherwise.
 * @throws when the cwd escapes the caller's allowed root — no child is spawned
 */
export async function runExternal(
  argv: string[],
  options: ExternalToolOptions,
  signal?: AbortSignal,
): Promise<ExternalRun> {
  const spawn = options.spawn ?? ((opts,) => Bun.spawn(opts,) as unknown as ExternalProcess);
  const cwd = options.cwd ?? process.cwd();
  const allowedRoot = options.sharedRoot ?? options.allowedRoot;
  // Spawn with the RESOLVED cwd, not the pre-check string: a symlink swapped
  // between the check and the spawn would otherwise escape the allowed root.
  let resolvedCwd = cwd;
  if (allowedRoot !== undefined) {
    try {
      resolvedCwd = await resolveWithinScope(allowedRoot, cwd,);
    } catch (error) {
      throw new Error(
        `external tool cwd "${cwd}" is outside the caller's allowed root "${allowedRoot}" — an explicitly shared root is required`,
        { cause: error, },
      );
    }
  }

  const child = spawn({
    cmd: argv,
    cwd: resolvedCwd,
    // ponytail: scoped env replaces the server env; no merge — add one only if a caller needs inherited provider keys.
    env: scrubEnv(options.env ?? process.env,),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  },);

  let killReason: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hardTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = Promise.withResolvers<never>();
  // After SIGTERM, a short grace then SIGKILL: a child that ignores
  // SIGTERM must not keep the tool call alive past its deadline.
  const terminate = (): void => {
    child.kill();
    hardTimer = setTimeout(() => child.kill("SIGKILL",), KILL_GRACE_MS,);
  };

  timer = setTimeout(() => {
    killReason = `external tool timed out after ${options.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`;
    terminate();
    deadline.reject(new Error(killReason,),);
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS,);

  // Reject before killing: the caller must see the abort, not a killed exit code.
  const onAbort = () => {
    killReason = "external tool aborted";
    deadline.reject(new Error(killReason,),);
    terminate();
  };

  if (signal?.aborted) { onAbort(); }
  else { signal?.addEventListener("abort", onAbort, { once: true, },); }

  try {
    await Promise.race([child.exited, deadline.promise,],);
  } catch (error) {
    if (!killReason) { throw error; }
    // Drain partial output before surfacing the timeout/abort, but bound
    // the wait: a child that ignores both SIGTERM and the SIGKILL
    // escalation must not hang the call.
    const gaveUp = Promise.withResolvers<[string, string,]>();
    const giveUpTimer = setTimeout(() => gaveUp.resolve(["", "",],), KILL_GRACE_MS * 2,);

    // The drain must never reject: when the grace timer wins the race the
    // drain promise is abandoned, and a late rejection would surface as an
    // unhandled rejection. A drain failure degrades to empty output and is
    // reported through the error message (the module convention: a
    // structured failure result, never a throw).
    let drainFailure = "";
    const drained = (async () => {
      const stdout = (await readCappedText(child.stdout, MAX_EXTERNAL_OUTPUT_BYTES,)).text;
      const stderr = (await readCappedText(child.stderr, MAX_EXTERNAL_OUTPUT_BYTES,)).text;
      return [stdout, stderr,] as const;
    })().catch((error: unknown,) => {
      drainFailure = ` (output drain failed: ${
        (error instanceof Error ? error.message : String(error,)).slice(0, 200,)
      })`;

      return ["", "",] as const;
    },);

    const [stdout, stderr,] = await Promise.race([drained, gaveUp.promise,],);
    const code = await Promise.race([
      child.exited.catch(() => -1),
      gaveUp.promise.then(() => -1),
    ],);

    clearTimeout(giveUpTimer,);

    return {
      code,
      stdout,
      stderr,
      truncated: stdout.length === MAX_EXTERNAL_OUTPUT_BYTES,
      errorMessage: `${killReason}${drainFailure}`,
    };
  } finally {
    clearTimeout(timer,);
    if (hardTimer !== undefined) { clearTimeout(hardTimer,); }
    signal?.removeEventListener("abort", onAbort,);
  }

  const out = await readCappedText(child.stdout, MAX_EXTERNAL_OUTPUT_BYTES,);
  const err = await readCappedText(child.stderr, MAX_EXTERNAL_OUTPUT_BYTES,);
  return {
    code: await child.exited,
    stdout: out.text,
    stderr: err.text,
    truncated: out.truncated,
  };
}

export function toResult(label: string, run: ExternalRun,): ToolResult {
  if (run.errorMessage) {
    return {
      content: jsonStringifyOr({
        error: redactRemoteUrl(run.errorMessage,),
        stdout: run.stdout,
        stderr: redactRemoteUrl(run.stderr,),
      },),
      isError: true,
      metadata: { tool: label, bytes: run.stdout.length, truncated: run.truncated, },
    };
  }

  if (run.code !== 0) {
    return errorResult(`${label} exited ${run.code}: ${redactRemoteUrl(run.stderr,).slice(0, 2000,)}`,);
  }

  return {
    content: run.stdout,
    metadata: { tool: label, bytes: run.stdout.length, truncated: run.truncated, },
  };
}
