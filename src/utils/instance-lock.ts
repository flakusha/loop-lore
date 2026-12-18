// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-instance FIFO lock shared by the local blender/python bridges.
 *
 * Jobs for the same instance are serialized; different instances run in
 * parallel. Each consumer owns its own lock scope so the two bridges never
 * serialize against each other.
 */

/** Options for {@link InstanceLock.withLock}. */
export interface InstanceLockOptions {
  /** Milliseconds before the task is rejected. Defaults to 30000. Use 0 or Infinity to disable. */
  timeout?: number;
  /** Abort signal; aborting rejects the task and releases the lock. */
  signal?: AbortSignal;
}

/** A lock scope with its own queue map. */
export interface InstanceLock {
  /** Run `fn` once every earlier task for `key` has settled. */
  withLock: <T,>(
    key: string,
    fn: () => Promise<T>,
    timeoutOrOpts?: number | AbortSignal | InstanceLockOptions,
  ) => Promise<T>;
  /** Drop queued-per-instance tails (test seam). */
  reset: () => void;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function normalizeOpts(
  opts: number | AbortSignal | InstanceLockOptions | undefined,
): { timeout: number; signal: AbortSignal | undefined } {
  if (typeof opts === "number") { return { timeout: opts, signal: undefined, }; }
  if (opts instanceof AbortSignal) { return { timeout: DEFAULT_TIMEOUT_MS, signal: opts, }; }
  return {
    timeout: opts?.timeout ?? DEFAULT_TIMEOUT_MS,
    signal: opts?.signal,
  };
}

/** Create an independent instance lock scope. */
export function createInstanceLock(): InstanceLock {
  const tails = new Map<string, Promise<void>>();

  const withLock = async <T,>(
    key: string,
    fn: () => Promise<T>,
    timeoutOrOpts?: number | AbortSignal | InstanceLockOptions,
  ): Promise<T> => {
    const { timeout, signal, } = normalizeOpts(timeoutOrOpts,);
    const previous = tails.get(key,) ?? Promise.resolve();
    const { promise: mine, resolve: release, } = Promise.withResolvers<void>();

    tails.set(key, mine,);
    await previous;

    if (signal?.aborted) {
      if (tails.get(key,) === mine) { tails.delete(key,); }
      release();
      throw new Error("instance lock aborted",);
    }

    let timer: NodeJS.Timeout | undefined;
    let abortHandler: (() => void) | undefined;
    const abortPromise = signal
      ? new Promise<never>((_, reject,) => {
        abortHandler = () => reject(new Error("instance lock aborted",),);
        signal.addEventListener("abort", abortHandler, { once: true, },);
      },)
      : new Promise<never>(() => {/* never settles */},);

    const timeoutPromise = (timeout > 0 && Number.isFinite(timeout,))
      ? new Promise<never>((_, reject,) => {
        timer = setTimeout(() => reject(new Error(`instance lock timed out after ${timeout}ms`,),), timeout,);
      },)
      : new Promise<never>(() => {/* never settles */},);

    try {
      return await Promise.race([fn(), timeoutPromise, abortPromise,],);
    } finally {
      clearTimeout(timer,);
      if (signal && abortHandler) { signal.removeEventListener("abort", abortHandler,); }
      if (tails.get(key,) === mine) { tails.delete(key,); }
      release();
    }
  };

  return { withLock, reset: () => tails.clear(), };
}
