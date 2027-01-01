// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { homedir, } from "node:os";
import { resolve, } from "node:path";
import { safeFetch, } from "../../utils/safe-fetch";
import {
  BINARY_CANDIDATES,
  binaryResolutionHint,
  findBinary,
  isPortFree,
  waitForHealth,
} from "../external-server-utils";
import { spawnLogged, } from "./spawn-logged";
import type { HonkboxOptions, ServerExternalHost, ServerInstance, } from "./types";

// ── Helper: expand ~ to home directory ─────────────────────
/**
 * @param path
 */
export function expandPath(path: string,): string {
  if (path === "~") {
    return homedir();
  }

  if (path.startsWith("~/",)) {
    return `${homedir()}${path.slice(1,)}`;
  }

  return path;
}

/**
 * Start honkbox server (`honkbox serve`) on the given port.
 *
 * Mirrors the llama.cpp spawn path: findBinary → isPortFree → spawn →
 * waitForHealth → instance push. Skips (returns null) when the binary is
 * missing or the port is unavailable; kills the process when the health
 * endpoint never becomes ready.
 *
 * Bind policy: loop-lore always starts honkbox loopback (host defaults to
 * 127.0.0.1). Honkbox itself refuses unauthenticated non-loopback binds, so a
 * non-loopback `host` simply fails closed upstream — loop-lore never passes
 * `--allow-unauthenticated-bind`.
 * @param host
 * @param opts
 * @returns {Promise<ServerInstance | null>}
 */
export async function startHonkbox(
  host: ServerExternalHost,
  opts: HonkboxOptions,
): Promise<ServerInstance | null> {
  const binary = findBinary("honkbox", { binaryPath: opts.binaryPath, },);
  if (!binary) {
    host.log.warn("honkbox not found in PATH — skipping auto-start", {
      binaryCandidates: BINARY_CANDIDATES["honkbox"],
      hint: binaryResolutionHint("honkbox",),
    },);

    return null;
  }

  if (!(await isPortFree(opts.port,))) {
    host.log.warn("Port in use — skipping honkbox auto-start", { port: opts.port, },);
    return null;
  }

  const bindHost = opts.host ?? "127.0.0.1";
  const args: string[] = [
    binary,
    "serve",
    "--port",
    String(opts.port,),
    "--host",
    bindHost,
  ];

  if (opts.configPath) {
    args.push("--config", resolve(expandPath(opts.configPath,),),);
  }

  if (opts.dataDir) {
    args.push("--data-dir", resolve(expandPath(opts.dataDir,),),);
  }

  if (opts.envFile) {
    args.push("--env-file", resolve(expandPath(opts.envFile,),),);
  }

  if (opts.llmBackend) { args.push("--llm-backend", opts.llmBackend,); }

  if (opts.extraArgs) { args.push(...opts.extraArgs,); }

  if (!opts.apiKey) {
    host.log.warn(
      "honkbox auto-start has no apiKey — a bearer-configured honkbox will 401 every call; a HONKBOX_API_KEY in the env file is not used for API auth, set generation.autoStart.honkbox.apiKey instead",
      { port: opts.port, },
    );
  }

  host.log.info("Starting honkbox", { binary, port: opts.port, host: bindHost, },);
  // Honkbox reads its bearer key from its own process env per request
  // (default HONKBOX_API_KEY), so hand the configured key to the child.
  // Without it, an auth-enabled honkbox 401s every loop-lore call.
  const proc = spawnLogged({
    cmd: args,
    name: "honkbox",
    host,
    ...(opts.apiKey ? { env: { HONKBOX_API_KEY: opts.apiKey, }, } : {}),
  },);

  const ready = await waitForHonkboxReady(proc, opts.port,);
  if (!ready.ok) {
    proc.kill();
    if (ready.exitCode !== undefined) {
      host.log.warn("honkbox exited before ready", {
        port: opts.port,
        exitCode: ready.exitCode,
        lastPhase: ready.lastPhase ?? "unknown",
      },);
    } else {
      host.log.warn("honkbox did not become ready within timeout", {
        port: opts.port,
        ...(ready.lastPhase ? { lastPhase: ready.lastPhase, } : {}),
      },);
    }

    return null;
  }

  const instance: ServerInstance = {
    type: "honkbox",
    process: proc,
    port: opts.port,
    pid: proc.pid,
    startedAt: Date.now(),
    launch: { kind: "honkbox", opts, },
  };

  host.instances.push(instance,);
  host.log.info("honkbox ready", { port: opts.port, pid: proc.pid, },);
  return instance;
}

/** Outcome of the readiness wait: ready, timed out, or the child exited first. */
type HonkboxReadyWait =
  | { readonly ok: true }
  | { readonly ok: false; readonly exitCode?: number; readonly lastPhase?: string };

/** One `/ready` probe: the advertised phase, or undefined when the server
 * has no phase endpoint yet (pre-H1 builds) or answers non-JSON. */
async function fetchReadyPhase(port: number,): Promise<string | undefined> {
  const result = await safeFetch<unknown>(`http://127.0.0.1:${port}/ready`, {
    timeout: 2_000,
    handle401: false,
  },);

  if (!result.ok) { return undefined; }

  const phase = (result.data as { phase?: unknown } | undefined)?.phase;
  return typeof phase === "string" && phase.length > 0 ? phase : undefined;
}

/**
 * Wait for honkbox readiness. When `/ready` advertises a phase, poll it:
 * a phase change resets the 60s budget, so a slow-but-progressing start
 * (catalog scan) survives past 60s, and an exit-before-ready names the
 * exit code and last phase. Without a phase endpoint (older honkbox),
 * fall back to the `/health` probe exactly as before.
 * @param proc - the spawned honkbox process
 * @param port - port the child was asked to bind
 * @returns the readiness outcome
 */
async function waitForHonkboxReady(
  proc: { readonly exited: Promise<number> },
  port: number,
): Promise<HonkboxReadyWait> {
  // Brief retry: the child may not be listening on the first probe yet.
  let phase: string | undefined;
  for (let attempt = 0; attempt < 4 && phase === undefined; attempt++) {
    phase = await fetchReadyPhase(port,);
    if (phase === undefined) { await Bun.sleep(250,); }
  }

  if (phase === undefined) {
    const raced = await Promise.race([
      waitForHealth(`http://127.0.0.1:${port}/health`, { timeoutMs: 60_000, },).then((ok,) => ({
        exited: false as const,
        ok,
      })),
      proc.exited.then((code,) => ({ exited: true as const, code, })),
    ],);

    if (raced.exited) { return { ok: false, exitCode: raced.code, lastPhase: "health", }; }
    return raced.ok ? { ok: true, } : { ok: false, };
  }

  let lastPhase = phase;
  let deadline = Date.now() + 60_000;
  while (phase !== "serving") {
    if (Date.now() >= deadline) { return { ok: false, lastPhase, }; }
    const raced = await Promise.race([
      Bun.sleep(500,).then(() => undefined),
      proc.exited.then((code,) => code),
    ],);

    if (typeof raced === "number") { return { ok: false, exitCode: raced, lastPhase, }; }
    const next = await fetchReadyPhase(port,);
    if (next !== undefined && next !== phase) {
      phase = next;
      lastPhase = next;
      deadline = Date.now() + 60_000;
    }
  }

  return { ok: true, };
}
