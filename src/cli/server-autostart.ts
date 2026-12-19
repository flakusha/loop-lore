// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Local-server autostart for `lolo`, the TUI and the F3 harness overlay.
 * Remote API bases are never spawned, and opt-out is honoured everywhere.
 */
import { spawn, } from "node:child_process";
import { constants as osConstants, } from "node:os";
import { fileURLToPath, } from "node:url";
import { sleep, } from "../utils";
import { getApiBase, } from "../utils/api-base";
import { safeFetch, } from "../utils/safe-fetch";

/** Handle returned once a server has been started by this process. */
export interface LocalServerHandle {
  readonly apiBase: string;
  stop(): Promise<void>;
}

/** Options for {@link ensureLocalServer}. */
export interface LocalServerOptions {
  apiBase?: string;
  noAutoStart?: boolean;
  timeoutMs?: number;
}

/** The child surface autostart needs; a fake satisfies it in unit tests. */
export interface ServerChild {
  readonly pid?: number;
  /** Captured startup stderr, drained so the child never blocks on a full pipe. */
  readonly stderr?: NodeJS.ReadableStream | null;
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null,) => void,): unknown;
  once(event: "error", listener: (error: Error,) => void,): unknown;
  kill(signal?: NodeJS.Signals,): boolean;
}

/** Startup failure carrying the child exit code (75 = supervised retry). */
export class LocalServerStartError extends Error {
  /**
   * @param message - operator-facing failure text with the stderr tail
   * @param exitCode - the code the CLI should exit with
   */
  constructor(message: string, readonly exitCode: number,) {
    super(message,);
    this.name = "LocalServerStartError";
  }
}

/** Spawn inputs derived from the requested API base. */
export interface SpawnOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

export type ProbeServer = (url: string, signal: AbortSignal,) => Promise<boolean>;
export type SpawnServer = (options: SpawnOptions,) => ServerChild;

const PROBE_TIMEOUT_MS = 1500;
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 2000;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP",] as const;
/** First-boot contention exit code the server uses (see src/server/index.ts). */
const FIRST_BOOT_RETRY_EXIT = 75;

let probeForTests: ProbeServer | undefined;
let spawnForTests: SpawnServer | undefined;
let active: Promise<LocalServerHandle | undefined> | undefined;

/**
 * Replace the network/process seams (tests only; no real fetch or child).
 * @param seams - replacement probe and/or spawn functions; undefined restores defaults
 */
export function setAutostartSeamsForTests(seams: {
  probe?: ProbeServer;
  spawn?: SpawnServer;
},): void {
  probeForTests = seams.probe;
  spawnForTests = seams.spawn;
}

/** Stop an auto-started child, clear the singleton and restore the seams. */
export async function resetAutostartForTests(): Promise<void> {
  const pending = active;
  active = undefined;
  if (pending) {
    try {
      await (await pending)?.stop();
    } catch { /* startup already failed */ }
  }

  probeForTests = undefined;
  spawnForTests = undefined;
}

/**
 * @param url - health URL
 * @param signal - bounded abort signal
 * @returns true only for a 2xx unauthenticated health response
 */
async function defaultProbe(url: string, signal: AbortSignal,): Promise<boolean> {
  const result = await safeFetch(url, { signal, parseJson: false, },);
  return result.ok && result.status >= 200 && result.status < 300;
}

/**
 * @param options - cwd and env for the child
 * @returns the spawned server process
 */
function defaultSpawn(options: SpawnOptions,): ServerChild {
  return spawn("bun", ["run", "src/server/index.ts",], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env, },
    // stderr is piped so a startup crash can quote its reason in the thrown error.
    stdio: ["ignore", "ignore", "pipe",],
  },);
}

/**
 * @param apiBase - resolved API base
 * @returns the port to bind when the base is loopback, undefined otherwise
 */
function loopbackPort(apiBase: string,): string | undefined {
  let url: URL;
  try {
    url = new URL(apiBase,);
  } catch {
    return undefined;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") { return undefined; }

  const host = url.hostname.replace(/^\[|\]$/g, "",);
  const loopback = host === "localhost" || host === "::1" || host.startsWith("127.",);
  if (!loopback) { return undefined; }

  return url.port || (url.protocol === "https:" ? "443" : "80");
}

/**
 * Probe first, then spawn and poll health. One shared promise makes the
 * handle a process-wide singleton even for concurrent callers.
 */
async function maybeStart(
  apiBase: string,
  port: string,
  timeoutMs: number,
): Promise<LocalServerHandle | undefined> {
  const probe = probeForTests ?? defaultProbe;
  const healthUrl = `${apiBase}/api/health`;
  try {
    if (await probe(healthUrl, AbortSignal.timeout(PROBE_TIMEOUT_MS,),)) { return undefined; }
  } catch {
    // An unreachable server is exactly why we are here; spawn instead.
  }

  const child = (spawnForTests ?? defaultSpawn)({
    cwd: fileURLToPath(new URL("../..", import.meta.url,),),
    env: { PORT: port, HOST: "127.0.0.1", },
  },);

  let exited: string | undefined;
  let exitCode: number | undefined;
  /** Last chunk of the child's stderr, quoted in the startup error. */
  let stderrTail = "";
  const STDERR_TAIL_MAX = 2048;
  child.stderr?.on("data", (chunk: Buffer | string,) => {
    stderrTail = `${stderrTail}${String(chunk,)}`.slice(-STDERR_TAIL_MAX,);
  },);

  const onExit = (code: number | null, signal: NodeJS.Signals | null,) => {
    exitCode = code ?? (signal === null ? undefined : 128 + (osConstants.signals[signal] ?? 0));
    exited = `server exited during startup (${code !== null ? `code ${code}` : `signal ${signal ?? "unknown"}`})`;
  };

  const onError = (error: Error,) => {
    exited = `server failed to start: ${error.message}`;
  };

  child.once("exit", onExit,);
  child.once("error", onError,);

  const killChild = () => {
    if (!exited) { child.kill("SIGTERM",); }
  };

  const signalHandlers = new Map<NodeJS.Signals, () => void>();
  process.once("exit", killChild,);
  for (const signal of STOP_SIGNALS) {
    const handler = () => {
      killChild();
      process.off(signal, handler,);
      process.kill(process.pid, signal,);
    };

    signalHandlers.set(signal, handler,);
    process.once(signal, handler,);
  }

  let stopped = false;
  /** Kill only the child we spawned; never a pre-existing server. */
  async function stop(): Promise<void> {
    if (stopped) { return; }
    stopped = true;
    process.off("exit", killChild,);
    for (const [signal, handler,] of signalHandlers) { process.off(signal, handler,); }
    if (exited) { return; }

    const done = Promise.withResolvers<void>();
    child.once("exit", () => done.resolve(),);
    child.kill("SIGTERM",);
    await Promise.race([done.promise, sleep(STOP_TIMEOUT_MS,),],);
    if (!exited) { child.kill("SIGKILL",); }
  }

  const handle: LocalServerHandle = { apiBase, stop, };
  const hint =
    `Start it manually with \`bun run start\`, or disable autostart with --no-autostart / LOOP_LORE_NO_AUTOSTART=1.`;

  /** Quote the child stderr tail and keep its exit code (75 = retry). */
  const startupError = (): LocalServerStartError => {
    const tail = stderrTail.trim();
    const reason = exited ?? `did not become healthy within ${timeoutMs}ms`;
    return new LocalServerStartError(
      `Could not start Loop Lore at ${apiBase}: ${reason}.${tail === "" ? "" : `\n${tail}`} ${hint}`,
      exitCode !== undefined && (exitCode === FIRST_BOOT_RETRY_EXIT || exitCode >= 128) ? exitCode : 1,
    );
  };

  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited) { throw startupError(); }
      if (await probe(healthUrl, AbortSignal.timeout(PROBE_TIMEOUT_MS,),)) { return handle; }
      await sleep(Math.min(100, Math.max(0, deadline - Date.now(),),),);
    }

    throw startupError();
  } catch (error: unknown) {
    await stop();
    throw error;
  }
}

/**
 * Ensure a local server is listening for API-backed commands.
 * @param options - explicit base, opt-out, and startup timeout override
 * @returns the singleton handle when this process spawned a server, else undefined
 * @throws if a spawned server fails to become healthy
 */
export async function ensureLocalServer(
  options: LocalServerOptions = {},
): Promise<LocalServerHandle | undefined> {
  if (options.noAutoStart || process.env.LOOP_LORE_NO_AUTOSTART === "1") { return undefined; }
  if (active) { return active; }

  const apiBase = (options.apiBase ?? getApiBase()).replace(/\/+$/, "",);
  const port = loopbackPort(apiBase,);
  if (!port) { return undefined; }

  const pending = maybeStart(apiBase, port, options.timeoutMs ?? START_TIMEOUT_MS,);
  active = pending;
  try {
    const handle = await pending;
    if (!handle && active === pending) { active = undefined; }
    return handle;
  } catch (error: unknown) {
    if (active === pending) { active = undefined; }
    throw error;
  }
}
