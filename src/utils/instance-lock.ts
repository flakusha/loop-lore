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
  /**
   * Milliseconds before the caller is rejected. Disabled by default: each
   * bridge already bounds its own job, so a lock-level timer only races that
   * timeout. A timed-out task keeps the lock until it settles.
   */
  timeout?: number;
  /** Abort signal; aborting rejects the caller. The lock is kept until the task settles. */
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

function normalizeOpts(
  opts: number | AbortSignal | InstanceLockOptions | undefined,
): { timeout: number | undefined; signal: AbortSignal | undefined } {
  if (typeof opts === "number") { return { timeout: opts, signal: undefined, }; }
  if (opts instanceof AbortSignal) { return { timeout: undefined, signal: opts, }; }
  return {
    timeout: opts?.timeout,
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

    const releaseTail = () => {
      if (tails.get(key,) === mine) { tails.delete(key,); }
      release();
    };

    if (signal?.aborted) {
      releaseTail();
      throw new Error("instance lock aborted",);
    }

    let run: Promise<T>;
    try {
      run = fn();
    } catch (error) {
      releaseTail();
      throw error;
    }

    // The tail stays occupied until the task settles, even after the caller
    // was rejected: fn cannot be cancelled, so mutual exclusion must hold.
    void run.then(releaseTail, releaseTail,);

    const neverSettles = Promise.withResolvers<never>().promise;

    let abortHandler: (() => void) | undefined;
    let abortPromise: Promise<never> = neverSettles;
    if (signal) {
      const abortGate = Promise.withResolvers<never>();
      abortHandler = () => abortGate.reject(new Error("instance lock aborted",),);
      signal.addEventListener("abort", abortHandler, { once: true, },);
      abortPromise = abortGate.promise;
    }

    let timer: NodeJS.Timeout | undefined;
    let timeoutPromise: Promise<never> = neverSettles;
    if (timeout !== undefined && timeout > 0 && Number.isFinite(timeout,)) {
      const timeoutGate = Promise.withResolvers<never>();
      timer = setTimeout(
        () => timeoutGate.reject(new Error(`instance lock timed out after ${timeout}ms`,),),
        timeout,
      );

      timeoutPromise = timeoutGate.promise;
    }

    try {
      return await Promise.race([run, timeoutPromise, abortPromise,],);
    } finally {
      clearTimeout(timer,);
      if (signal && abortHandler) { signal.removeEventListener("abort", abortHandler,); }
    }
  };

  return { withLock, reset: () => tails.clear(), };
}
