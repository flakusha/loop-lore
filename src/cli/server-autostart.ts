// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 390
// Cohesive autostart lifecycle: probe, TLS trust, spawn and singleton stop share one module.

/**
 * Local-server autostart for `lolo`, the TUI and the F3 harness overlay.
 * Remote API bases are never spawned, and opt-out is honoured everywhere.
 */
import { spawn, } from "node:child_process";
import fs from "node:fs";
import { constants as osConstants, } from "node:os";
import { fileURLToPath, } from "node:url";
import { ensureTlsCerts, type TlsFiles, } from "../config/cert";
import { loadConfig, } from "../config/load";
import type { TlsConfig, } from "../config/schema";
import { resolveInstanceSlug, } from "../config/state-dir";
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

/** Loopback TLS material prepared for an https autostart. */
export interface LoopbackTls {
  readonly keyPath: string;
  readonly certPath: string;
  readonly caPem: string;
}

/** Loopback-only CA passed to the health probe; never a global insecure switch. */
export interface ProbeTls {
  readonly ca: readonly string[];
}

export type ProbeServer = (url: string, signal: AbortSignal, tls?: ProbeTls,) => Promise<boolean>;
export type SpawnServer = (options: SpawnOptions,) => ServerChild;
export type PrepareLoopbackTls = (apiBase: string,) => LoopbackTls;

interface LoopbackTarget {
  readonly scheme: "http" | "https";
  readonly port: string;
}

const PROBE_TIMEOUT_MS = 1500;
const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 2000;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP",] as const;
/** First-boot contention exit code the server uses (see src/server/index.ts). */
const FIRST_BOOT_RETRY_EXIT = 75;
const CERT_ERROR_PATTERN = /cert|self[ -]?signed|unable to verify|altname|issuer|sigalg/i;
const SCHEME_ERROR_PATTERN =
  /wrong version|EPROTO|ERR_SSL|expected http|parse error|invalid constant|handshake failure|unsupported protocol/i;

let probeForTests: ProbeServer | undefined;
let spawnForTests: SpawnServer | undefined;
let prepareTlsForTests: PrepareLoopbackTls | undefined;
let active: Promise<LocalServerHandle | undefined> | undefined;

/**
 * Replace the network/process seams (tests only; no real fetch or child).
 * @param seams - replacement probe, spawn and/or TLS resolver functions; undefined restores defaults
 */
export function setAutostartSeamsForTests(seams: {
  probe?: ProbeServer;
  spawn?: SpawnServer;
  tls?: PrepareLoopbackTls;
},): void {
  probeForTests = seams.probe;
  spawnForTests = seams.spawn;
  prepareTlsForTests = seams.tls;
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
  prepareTlsForTests = undefined;
}

/**
 * Flatten an error and its cause chain into one operator-facing detail line.
 * @param error - thrown value
 * @returns error code, message and cause text
 */
function errorDetail(error: unknown,): string {
  if (!(error instanceof Error)) { return String(error,); }
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  const cause = "cause" in error && error.cause !== undefined ? ` (${errorDetail(error.cause,)})` : "";
  return `${code === "" ? "" : `${code}: `}${error.message}${cause}`;
}

/**
 * @param error - probe failure
 * @returns certificate, scheme, or connection failure class
 */
function classifyProbeFailure(error: unknown,): "certificate" | "scheme" | "connection" {
  const detail = errorDetail(error,);
  if (CERT_ERROR_PATTERN.test(detail,)) { return "certificate"; }
  if (SCHEME_ERROR_PATTERN.test(detail,)) { return "scheme"; }
  return "connection";
}

/**
 * @param apiBase - resolved API base
 * @param detail - what failed
 * @returns actionable local-server failure for TLS/certificate problems
 */
function tlsCertificateError(apiBase: string, detail: string,): LocalServerStartError {
  return new LocalServerStartError(
    `TLS certificate error for ${apiBase}: ${detail}. Refusing to spawn a plaintext server on an HTTPS port; fix server.tls (TLS_KEY/TLS_CERT) or use an http:// loopback base.`,
    1,
  );
}

/**
 * @param apiBase - resolved API base
 * @param detail - what failed
 * @returns actionable scheme-mismatch failure
 */
function tlsSchemeMismatchError(apiBase: string, detail: string,): LocalServerStartError {
  return new LocalServerStartError(
    `TLS scheme mismatch for ${apiBase}: ${detail}. Use the matching http:// or https:// API base.`,
    1,
  );
}

/**
 * Turn a probe failure into the right outcome: TLS/scheme failures throw now,
 * plain connection failures are returned so startup can spawn and retry.
 * @param apiBase - resolved API base
 * @param error - probe failure
 * @returns connection failure detail
 * @throws {LocalServerStartError} for certificate or scheme-mismatch failures
 */
function handleProbeFailure(apiBase: string, error: unknown,): string {
  const kind = classifyProbeFailure(error,);
  if (kind === "certificate") {
    throw tlsCertificateError(apiBase, `certificate verification failed: ${errorDetail(error,)}`,);
  }

  if (kind === "scheme") { throw tlsSchemeMismatchError(apiBase, errorDetail(error,),); }
  return errorDetail(error,);
}

/**
 * Provision/reuse the loopback certificate and load the PEM trusted by the probe.
 * @param apiBase - https loopback base
 * @returns resolved TLS paths and the loopback CA PEM
 * @throws {LocalServerStartError} when TLS is disabled, provisioning fails, or the cert is unreadable/invalid
 */
function prepareDefaultLoopbackTls(apiBase: string,): LoopbackTls {
  let tlsConfig: TlsConfig | undefined;
  try {
    tlsConfig = loadConfig(undefined, { skipFirstBootPromotion: true, },).server.tls;
  } catch (error) {
    throw tlsCertificateError(apiBase, `could not load server TLS configuration: ${errorDetail(error,)}`,);
  }

  if (!tlsConfig) {
    throw tlsSchemeMismatchError(apiBase, "server.tls is disabled in configuration, so the server cannot serve HTTPS",);
  }

  let tlsFiles: TlsFiles | null;
  try {
    tlsFiles = ensureTlsCerts(tlsConfig,);
  } catch (error) {
    throw tlsCertificateError(apiBase, `certificate provisioning failed: ${errorDetail(error,)}`,);
  }

  if (!tlsFiles) {
    throw tlsCertificateError(apiBase, "certificate provisioning returned no files",);
  }

  let certPem: string;
  try {
    certPem = fs.readFileSync(tlsFiles.cert, "utf8",);
  } catch (error) {
    throw tlsCertificateError(apiBase, `certificate file ${tlsFiles.cert} is unreadable: ${errorDetail(error,)}`,);
  }

  if (!certPem.includes("-----BEGIN CERTIFICATE-----",)) {
    throw tlsCertificateError(apiBase, `certificate file ${tlsFiles.cert} is not a PEM certificate`,);
  }

  return { keyPath: tlsFiles.key, certPath: tlsFiles.cert, caPem: certPem, };
}

/**
 * @param apiBase - https loopback base
 * @returns prepared loopback TLS material
 * @throws {LocalServerStartError} on any TLS preparation failure
 */
function prepareLoopbackTls(apiBase: string,): LoopbackTls {
  const prepare = prepareTlsForTests ?? prepareDefaultLoopbackTls;
  try {
    return prepare(apiBase,);
  } catch (error) {
    if (error instanceof LocalServerStartError) { throw error; }
    throw tlsCertificateError(apiBase, `certificate provisioning failed: ${errorDetail(error,)}`,);
  }
}

/**
 * @param url - health URL
 * @param signal - bounded abort signal
 * @param tls - optional loopback-only CA for https probes
 * @returns true only for a 2xx unauthenticated health response
 * @throws when the failure indicates a TLS/certificate or scheme problem (or an https connection failure)
 */
async function defaultProbe(url: string, signal: AbortSignal, tls?: ProbeTls,): Promise<boolean> {
  const result = await safeFetch(url, {
    signal,
    parseJson: false,
    ...(tls ? { tls: { ca: [...tls.ca,], }, } : {}),
  },);

  if (result.ok) { return result.status >= 200 && result.status < 300; }

  const detail = errorDetail(result.error,);
  if (CERT_ERROR_PATTERN.test(detail,) || SCHEME_ERROR_PATTERN.test(detail,) || url.startsWith("https:",)) {
    throw result.error;
  }

  return false;
}

/**
 * Detect an existing listener speaking the opposite scheme so the caller gets
 * an actionable mismatch instead of a spawn collision or stale health timeout.
 * @param apiBase - resolved base URL
 * @param target - parsed loopback target
 * @param healthUrl - expected health URL
 * @param ca - optional CA for an https alternate probe
 * @returns mismatch error when the opposite scheme answers, else undefined
 */
async function detectSchemeMismatch(
  apiBase: string,
  target: LoopbackTarget,
  healthUrl: string,
  ca?: string,
): Promise<LocalServerStartError | undefined> {
  const oppositeScheme = target.scheme === "https" ? "http" : "https";
  const oppositeUrl = new URL(healthUrl,);
  oppositeUrl.protocol = `${oppositeScheme}:`;
  const outcome = await runProbe(
    oppositeUrl.toString(),
    AbortSignal.timeout(PROBE_TIMEOUT_MS,),
    oppositeScheme === "https" ? ca : undefined,
  );

  const oppositeAnswered = outcome.healthy ||
    (target.scheme === "https" && outcome.responded) ||
    (outcome.error !== undefined && looksLikeTlsError(outcome.error,) && !isConnectionFailure(outcome.error,));

  return oppositeAnswered ? mismatchError(apiBase, target, oppositeUrl,) : undefined;
}

/**
 * @param apiBase - resolved API base
 * @returns loopback scheme/port when the base is loopback, undefined otherwise
 */
function loopbackTarget(apiBase: string,): LoopbackTarget | undefined {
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

  return {
    scheme: url.protocol === "https:" ? "https" : "http",
    port: url.port || (url.protocol === "https:" ? "443" : "80"),
  };
}

/**
 * @param apiBase - resolved API base
 * @param port - https loopback port from the base
 * @param tls - provisioned loopback certificate paths
 * @returns child environment binding HTTPS to the base port and matching certs
 * @throws {LocalServerStartError} when a stable instance dir cannot be derived for the ephemeral HTTP bind
 */
function httpsSpawnEnv(apiBase: string, port: string, tls: LoopbackTls,): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PORT: "0",
    HOST: "127.0.0.1",
    SERVER_HTTPS_PORT: port,
    TLS_KEY: tls.keyPath,
    TLS_CERT: tls.certPath,
  };

  if (!process.env.LOOP_LORE_INSTANCE?.trim()) {
    try {
      env.LOOP_LORE_INSTANCE = resolveInstanceSlug(process.env,);
    } catch (error) {
      throw new LocalServerStartError(
        `Cannot autostart HTTPS server at ${apiBase}: could not resolve the instance directory (${
          errorDetail(error,)
        }). Set LOOP_LORE_INSTANCE and retry.`,
        1,
      );
    }
  }

  return env;
}

/**
 * Probe first, then spawn and poll health. One shared promise makes the
 * handle a process-wide singleton even for concurrent callers.
 */
async function maybeStart(
  apiBase: string,
  target: LoopbackTarget,
  timeoutMs: number,
): Promise<LocalServerHandle | undefined> {
  const probe = probeForTests ?? defaultProbe;
  const preparedTls = target.scheme === "https" ? prepareLoopbackTls(apiBase,) : undefined;
  const probeTls = preparedTls ? { ca: [preparedTls.caPem,], } : undefined;
  const healthUrl = `${apiBase}/api/health`;
  let lastProbeFailure: string | undefined;
  try {
    if (await probe(healthUrl, AbortSignal.timeout(PROBE_TIMEOUT_MS,), probeTls,)) { return undefined; }
  } catch (error) {
    lastProbeFailure = handleProbeFailure(apiBase, error,);
  }

  const env = preparedTls
    ? httpsSpawnEnv(apiBase, target.port, preparedTls,)
    : { PORT: target.port, HOST: "127.0.0.1", };

  const child = (spawnForTests ?? defaultSpawn)({
    cwd: fileURLToPath(new URL("../..", import.meta.url,),),
    env,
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
    const timeoutReason = lastProbeFailure === undefined
      ? `did not become healthy within ${timeoutMs}ms`
      : `did not become healthy within ${timeoutMs}ms (last probe failed: ${lastProbeFailure})`;

    const reason = exited ?? timeoutReason;
    return new LocalServerStartError(
      `Could not start Loop Lore at ${apiBase}: ${reason}.${tail === "" ? "" : `\n${tail}`} ${hint}`,
      exitCode !== undefined && (exitCode === FIRST_BOOT_RETRY_EXIT || exitCode >= 128) ? exitCode : 1,
    );
  };

  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited) { throw startupError(); }
      try {
        if (await probe(healthUrl, AbortSignal.timeout(PROBE_TIMEOUT_MS,), probeTls,)) { return handle; }
      } catch (error) {
        lastProbeFailure = handleProbeFailure(apiBase, error,);
      }

      await sleep(Math.min(100, Math.max(0, deadline - Date.now(),),),);
    }

    throw startupError();
  } catch (error: unknown) {
    await stop();
    throw error;
  }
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
  const target = loopbackTarget(apiBase,);
  if (!target) { return undefined; }

  const pending = maybeStart(apiBase, target, options.timeoutMs ?? START_TIMEOUT_MS,);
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
