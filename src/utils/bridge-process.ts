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
  /** The caller's AbortSignal fired and the process group was killed. */
  cancelled?: boolean;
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
  /** Extra child vars merged after the scrub; never scrubbed (caller-trusted escape hatch). */
  env?: Record<string, string | undefined>;
  /** Parent-env names kept even though they look secret (escape hatch). */
  allowEnv?: readonly string[];
  /** Abort the child: the process group is killed like a timeout. */
  signal?: AbortSignal;
}

/** @returns a SHA-256 digest of the exact bytes invoked. */
export function bridgeScriptDigest(value: string | Buffer | Uint8Array,): string {
  return createHash("sha256",).update(value,).digest("hex",);
}

/**
 * Secret-looking env segment dropped from a bridge child. Matching is on
 * whole underscore-delimited segments, so `PATH`, `HOME`, `LANG`,
 * `CUDA_VISIBLE_DEVICES` or `BLENDER_USER_CONFIG` pass while
 * `OPENAI_API_KEY`, `HF_TOKEN`, `AWS_SECRET_ACCESS_KEY` or `DB_PASSWORD` go.
 */
const SECRET_ENV_SEGMENT = /(^|_)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?|APIKEY)(_|$)/i;

/** Escape hatches for {@link buildBridgeEnv}. */
export interface BridgeEnvOverrides {
  /** Extra vars merged last, unscrubbed (the caller chose them). */
  env?: Record<string, string | undefined>;
  /** Parent-env names kept despite the secret scrub. */
  allowEnv?: readonly string[];
}

/**
 * Build the child environment: the parent env minus secret-looking names.
 * @returns a scrubbed copy; the parent env is never mutated
 */
export function buildBridgeEnv(
  parent: Record<string, string | undefined> = process.env,
  { env, allowEnv, }: BridgeEnvOverrides = {},
): Record<string, string> {
  const allowed = new Set(allowEnv ?? [],);
  const child: Record<string, string> = {};
  for (const [name, value,] of Object.entries(parent,)) {
    if (value === undefined) { continue; }
    if (!allowed.has(name,) && SECRET_ENV_SEGMENT.test(name,)) { continue; }
    child[name] = value;
  }

  for (const [name, value,] of Object.entries(env ?? {},)) {
    if (value === undefined) { delete child[name]; }
    else { child[name] = value; }
  }

  return child;
}

/**
 * Run one bridge child. Never throws on spawn failure: the error is
 * reported as `spawnError` with a null exit code (callers that ignore it
 * keep their previous "exited with unknown" wording). The child env is
 * scrubbed by {@link buildBridgeEnv}; aborting `signal` kills the process
 * group and resolves with `cancelled: true`, `exitCode: null`, `timedOut: false`.
 */
export async function runBridgeProcess(
  argv: string[],
  { timeoutMs, scriptDigest, maxStreamChars, fallbackBinary, cwd, env, allowEnv, signal, }: RunBridgeProcessOptions,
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

  if (signal?.aborted) {
    return {
      stdout: "",
      stderr: "",
      exitCode: null,
      timedOut: false,
      cancelled: true,
      provenance: stamp(null, false,),
    };
  }

  const detached = process.platform !== "win32";
  let proc;
  let spawnError: string | undefined;
  try {
    proc = spawn({
      cmd: argv,
      stdout: "pipe",
      stderr: "pipe",
      cwd,
      env: buildBridgeEnv(process.env, { env, allowEnv, },),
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

  const aborted = Promise.withResolvers<boolean>();
  const onAbort = () => {
    killTree();
    aborted.resolve(true,);
  };

  signal?.addEventListener("abort", onAbort, { once: true, },);
  if (signal?.aborted) { onAbort(); }

  const drainAfterKill = async () => {
    // ponytail: fixed 100ms post-kill stream grace; add a configurable drain if late bytes matter.
    const grace = Promise.withResolvers<void>();
    timer = setTimeout(grace.resolve, STREAM_GRACE_MS,);
    await Promise.race([Promise.allSettled([stdout.done, stderr.done,],), grace.promise,],);
    stdout.stop();
    stderr.stop();
  };

  try {
    const stop = await Promise.race([
      proc.exited.then(() => null, () => null,),
      timedOut.promise.then(() => "timeout" as const),
      aborted.promise.then(() => "cancelled" as const),
    ],);

    if (stop) {
      await drainAfterKill();
      return {
        stdout: stdout.text(),
        stderr: stderr.text(),
        exitCode: null,
        timedOut: stop === "timeout",
        ...(stop === "cancelled" ? { cancelled: true, } : {}),
        provenance: stamp(null, stop === "timeout",),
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
    signal?.removeEventListener("abort", onAbort,);
  }
}
