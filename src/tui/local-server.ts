// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounded local-server boot for the TUI. The shell paints first, then awaits
 * this cached promise; no card blocks on a server that never comes up.
 */
import { getLogger, } from "../logger";
import { asError, } from "../utils";

/** Structural shape of the shared handle (no static CLI import). */
export interface LocalServerHandle {
  apiBase: string;
  stop(): Promise<void>;
}

/** Boot outcome; `skipped` means opt-out, non-loopback, or already running. */
export type LocalServerState = "starting" | "ready" | "skipped" | "unavailable";

/** @returns what the bounded boot settled to, with the handle when owned */
export interface LocalServerStart {
  state: LocalServerState;
  handle?: LocalServerHandle;
  /** Human-readable startup failure reason (no secrets). */
  error?: string;
}

/** Injection seam for hermetic tests; production takes the shared contract. */
export interface StartLocalServerOptions {
  ensure?: () => Promise<LocalServerHandle | undefined>;
  timeoutMs?: number;
}

/** Concrete signature injected into the app shell for hermetic tests. */
export type StartLocalServer = (options?: StartLocalServerOptions,) => Promise<LocalServerStart>;

/** Status row shown while the bounded boot is in flight. */
export const LOCAL_SERVER_STARTING = "starting local server…";

const DEFAULT_TIMEOUT_MS = 8000;
const TIMED_OUT = Symbol("timed-out",);
type RaceResult = LocalServerHandle | undefined | typeof TIMED_OUT;

let startPromise: Promise<LocalServerStart> | undefined;

/**
 * One bounded boot. The timeout always wins over a hung ensure; a handle that
 * arrives afterwards is stopped instead of leaking a child process.
 * @param options - injected ensure/timer for tests
 * @returns the settled state and owned handle
 */
async function boot(options: StartLocalServerOptions,): Promise<LocalServerStart> {
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_TIMEOUT_MS,);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ensure = options.ensure ?? (async () => {
    // Dynamic by design: a static CLI import would load server code during
    // src/tui/import-purity.test.ts's import-every-module pass.
    const { ensureLocalServer, } = await import("../cli/server-autostart");
    return ensureLocalServer();
  });

  // Always observed: a timeout must not leave a rejected promise unhandled.
  const work: Promise<LocalServerHandle | undefined> = Promise.resolve().then(ensure,);
  const timeout = Promise.withResolvers<typeof TIMED_OUT>();
  timer = setTimeout(() => timeout.resolve(TIMED_OUT,), timeoutMs,);
  try {
    const result = await Promise.race<RaceResult>([work, timeout.promise,],);
    if (result === TIMED_OUT) {
      void work.then((late,) => {
        if (late) { void late.stop().catch(() => undefined); }
      },).catch(() => undefined);

      return { state: "unavailable", error: `local server startup timed out after ${timeoutMs}ms`, };
    }

    return result ? { state: "ready", handle: result, } : { state: "skipped", };
  } catch (error) {
    const message = asError(error,).message;
    getLogger().warn(`tui: local server autostart failed: ${message}`,);
    return { state: "unavailable", error: message, };
  } finally {
    clearTimeout(timer,);
  }
}

/**
 * Start (or join) the one local-server boot. Options are read on the first
 * call only; every later caller gets the same promise.
 * @param options - test seams; production takes the shared contract
 * @returns the cached boot promise
 */
export function startLocalServer(options: StartLocalServerOptions = {},): Promise<LocalServerStart> {
  return startPromise ??= boot(options,);
}

/**
 * Resolve when the bounded boot has settled (any outcome). Overlays call this
 * so an early F3/F6/F7/F8 waits at most the boot bound.
 * @returns the cached boot promise
 */
export function whenServerReady(): Promise<LocalServerStart> {
  return startLocalServer();
}

/** Request stop of an owned handle; exit cleanup belongs to the core module. */
export function requestLocalServerStop(): void {
  const pending = startPromise;
  if (!pending) { return; }
  void pending.then((result,) => {
    if (result.handle) { void result.handle.stop().catch(() => undefined); }
  },).catch(() => undefined);
}

/**
 * Tests only: drop the cached promise so the next call can inject a new seam.
 * Production never calls this.
 */
export function resetLocalServer(): void {
  startPromise = undefined;
}
