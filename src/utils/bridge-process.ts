// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared child-process runner for the local blender/python bridges:
 * detached process-group kill on timeout, capped stream drain, and a
 * sha256 provenance stamp. Callers keep their own argv, messages and
 * fail-soft unions; this owns only the identical process mechanics.
 */
import { spawn, } from "bun";
import { createHash, } from "node:crypto";
import { collectStream, } from "./stream-collect";

/** Fixed post-kill stream grace before cancelling the drain. */
const STREAM_GRACE_MS = 100;

/** Reproducible stamp attached to every outcome that reached a process. */
export interface BridgeProvenance {
  binary: string;
  version: string;
  scriptDigest: string;
  startedAt: string;
  durationMs: number;
  exitCode: number | null;
  timedOut: boolean;
}

/** One bridge process run, drained and stamped. */
export interface BridgeProcessOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  provenance: BridgeProvenance;
  spawnError?: string;
}

/** Options for {@link runBridgeProcess}. */
export interface RunBridgeProcessOptions {
  timeoutMs: number;
  scriptDigest: string;
  maxStreamChars: number;
  /** Provenance binary when argv carries none. */
  fallbackBinary: string;
  cwd?: string;
}

/** @returns a SHA-256 digest of the exact bytes invoked. */
export function bridgeScriptDigest(value: string | Buffer | Uint8Array,): string {
  return createHash("sha256",).update(value,).digest("hex",);
}

/**
 * Run one bridge child. Never throws on spawn failure: the error is
 * reported as `spawnError` with a null exit code (callers that ignore it
 * keep their previous "exited with unknown" wording).
 */
export async function runBridgeProcess(
  argv: string[],
  { timeoutMs, scriptDigest, maxStreamChars, fallbackBinary, cwd, }: RunBridgeProcessOptions,
): Promise<BridgeProcessOutcome> {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const binary = argv[0] ?? fallbackBinary;
  const stamp = (exitCode: number | null, timedOut: boolean,): BridgeProvenance => ({
    binary,
    version: "unknown",
    scriptDigest,
    startedAt,
    durationMs: Date.now() - started,
    exitCode,
    timedOut,
  });

  const detached = process.platform !== "win32";
  let proc;
  let spawnError: string | undefined;
  try {
    proc = spawn({
      cmd: argv,
      stdout: "pipe",
      stderr: "pipe",
      cwd,
      detached,
      onExit(_child, _exitCode, _signal, error,) {
        if (error) { spawnError ??= error.message ?? String(error,); }
      },
    },);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err,);
    return {
      stdout: "",
      stderr: "",
      exitCode: null,
      timedOut: false,
      provenance: stamp(null, false,),
      spawnError: message,
    };
  }

  // A SIGTERM-trapping child (CUDA init, a recipe catching it) would otherwise
  // wedge the per-instance FIFO lock forever: escalate to a process-group SIGKILL.
  const killTree = () => {
    if (detached && proc.pid !== undefined) {
      try {
        process.kill(-proc.pid, "SIGKILL",);
        return;
      } catch { /* fall back to the direct child */ }
    }

    try {
      proc.kill();
    } catch { /* already gone */ }
  };

  const stdout = collectStream(proc.stdout, { maxChars: maxStreamChars, },);
  const stderr = collectStream(proc.stderr, { maxChars: maxStreamChars, },);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = Promise.withResolvers<boolean>();
  timer = setTimeout(() => {
    killTree();
    timedOut.resolve(true,);
  }, timeoutMs,);

  try {
    const expired = await Promise.race([
      proc.exited.then(() => false, () => false,),
      timedOut.promise,
    ],);

    if (expired) {
      // ponytail: fixed 100ms post-kill stream grace; add a configurable drain if late bytes matter.
      const grace = Promise.withResolvers<void>();
      timer = setTimeout(grace.resolve, STREAM_GRACE_MS,);
      await Promise.race([Promise.allSettled([stdout.done, stderr.done,],), grace.promise,],);
      stdout.stop();
      stderr.stop();
      return {
        stdout: stdout.text(),
        stderr: stderr.text(),
        exitCode: null,
        timedOut: true,
        provenance: stamp(null, true,),
        spawnError,
      };
    }

    await Promise.allSettled([stdout.done, stderr.done,],);
    return {
      stdout: stdout.text(),
      stderr: stderr.text(),
      exitCode: proc.exitCode,
      timedOut: false,
      provenance: stamp(proc.exitCode, false,),
      spawnError,
    };
  } finally {
    clearTimeout(timer,);
  }
}
