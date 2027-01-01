// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * llama-server binary introspection: bounded, env-scrubbed `--version`,
 * `--list-devices` and `--cache-list` probes. No outcome throws.
 */

import { type ChildProcess, spawn, } from "node:child_process";
import { scrubEnv, } from "../harness/env-scrub";

/** Budget for each binary introspection command when the caller pins none. */
const DEFAULT_LLAMA_SERVER_BINARY_TIMEOUT_MS = 2_500;

/** Options for {@link probeLlamaServerBinary}. */
export interface LlamaServerBinaryProbeOptions {
  /** Kill budget for each introspection command. */
  timeoutMs?: number;
}

/** Binary introspection outcome: version, devices and cached presets. */
export interface LlamaServerBinaryProbe {
  /** True when the binary could be spawned at all (executable exists). */
  ok: boolean;
  /** Resolved binary path that was probed. */
  binary: string;
  /** First line of `--version` output; null when the binary printed none. */
  version: string | null;
  /** Device lines from `--list-devices` (headers dropped). */
  devices: string[];
  /** Cached model presets from `--cache-list` (headers dropped). */
  presets: string[];
  /** Spawn failure detail; present only when the binary could not run. */
  detail?: string;
}

interface CommandOutcome {
  spawned: boolean;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
}

function nonEmptyLines(text: string,): string[] {
  return text
    .split(/\r?\n/u,)
    .map((line,) => line.trim())
    .filter((line,) => line.length > 0);
}

/** Listing output keeps data lines and drops human headers ending in a colon. */
function listingLines(text: string,): string[] {
  return nonEmptyLines(text,).filter((line,) => !line.endsWith(":",));
}

function settledOutcome(result: PromiseSettledResult<CommandOutcome>,): CommandOutcome {
  if (result.status === "fulfilled") { return result.value; }

  return {
    spawned: false,
    stdout: "",
    stderr: "",
    timedOut: false,
    error: result.reason instanceof Error ? result.reason.message : String(result.reason,),
  };
}

/**
 * Run one binary command with a hard timeout. Never rejects.
 * @param binary - resolved absolute binary path
 * @param args - command arguments
 * @param timeoutMs - kill budget
 * @returns collected outcome
 */
function runCommandBounded(binary: string, args: readonly string[], timeoutMs: number,): Promise<CommandOutcome> {
  const { promise, resolve, } = Promise.withResolvers<CommandOutcome>();
  let stdout = "";
  let stderr = "";
  let settled = false;
  let child: ChildProcess | null = null;
  let spawned = false;
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;

  const finish = (outcome: CommandOutcome,) => {
    if (settled) { return; }
    settled = true;
    clearTimeout(timer,);
    resolve(outcome,);
  };

  try {
    child = spawn(binary, [...args,], { stdio: ["ignore", "pipe", "pipe",], env: scrubEnv(), },);
  } catch (error) {
    finish({
      spawned: false,
      stdout: "",
      stderr: "",
      timedOut: false,
      error: error instanceof Error ? error.message : String(error,),
    },);

    return promise;
  }

  child.stdout?.setEncoding("utf8",);
  child.stdout?.on("data", (chunk: string,) => {
    stdout += chunk;
  },);

  child.stderr?.setEncoding("utf8",);
  child.stderr?.on("data", (chunk: string,) => {
    stderr += chunk;
  },);

  timer = setTimeout(() => {
    timedOut = true;
    child?.kill();
    finish({ spawned, stdout, stderr, timedOut, },);
  }, timeoutMs,);

  child.on("spawn", () => {
    spawned = true;
  },);

  child.on("error", (error,) => {
    finish({ spawned: false, stdout, stderr, timedOut: false, error: error.message, },);
  },);

  child.on("close", (code,) => {
    const failed = code !== null && code !== 0;
    finish({
      spawned,
      stdout,
      stderr,
      timedOut,
      ...(failed ? { error: `exited with code ${String(code,)}`, } : {}),
    },);
  },);

  return promise;
}

/**
 * Introspect a resolved llama-server binary: `--version`, `--list-devices`
 * and `--cache-list`, each bounded and env-scrubbed. Never throws.
 * @param binary - resolved binary path (caller resolves via findBinary)
 * @param options - optional timeout override
 * @returns binary probe record; `ok` is false only when the binary could not spawn
 */
export async function probeLlamaServerBinary(
  binary: string,
  options: LlamaServerBinaryProbeOptions = {},
): Promise<LlamaServerBinaryProbe> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LLAMA_SERVER_BINARY_TIMEOUT_MS;
  const [versionSettled, devicesSettled, presetsSettled,] = await Promise.allSettled([
    runCommandBounded(binary, ["--version",], timeoutMs,),
    runCommandBounded(binary, ["--list-devices",], timeoutMs,),
    runCommandBounded(binary, ["--cache-list",], timeoutMs,),
  ],);

  const versionResult = settledOutcome(versionSettled,);
  const devicesResult = settledOutcome(devicesSettled,);
  const presetsResult = settledOutcome(presetsSettled,);

  const spawned = versionResult.spawned || devicesResult.spawned || presetsResult.spawned;
  const firstError = [versionResult, devicesResult, presetsResult,]
    .map((result,) => result.error)
    .find((error,) => error !== undefined);

  const detail = spawned ? undefined : firstError ?? "failed to spawn llama-server";

  return {
    ok: spawned,
    binary,
    version: nonEmptyLines(versionResult.stdout,)[0] ?? nonEmptyLines(versionResult.stderr,)[0] ?? null,
    devices: listingLines(devicesResult.stdout,),
    presets: listingLines(presetsResult.stdout,),
    ...(detail !== undefined ? { detail, } : {}),
  };
}
