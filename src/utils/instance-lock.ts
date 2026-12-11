// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-instance FIFO lock shared by the local blender/python bridges.
 *
 * Jobs for the same instance are serialized; different instances run in
 * parallel. Each consumer owns its own lock scope so the two bridges never
 * serialize against each other.
 */

/** A lock scope with its own queue map. */
export interface InstanceLock {
  /** Run `fn` once every earlier task for `key` has settled. */
  withLock: <T,>(key: string, fn: () => Promise<T>,) => Promise<T>;
  /** Drop queued-per-instance tails (test seam). */
  reset: () => void;
}

/** Create an independent instance lock scope. */
export function createInstanceLock(): InstanceLock {
  const tails = new Map<string, Promise<void>>();

  const withLock = async <T,>(key: string, fn: () => Promise<T>,): Promise<T> => {
    const previous = tails.get(key,) ?? Promise.resolve();
    const { promise: mine, resolve: release, } = Promise.withResolvers<void>();

    tails.set(key, mine,);
    await previous;
    try {
      return await fn();
    } finally {
      if (tails.get(key,) === mine) { tails.delete(key,); }
      release();
    }
  };

  return { withLock, reset: () => tails.clear(), };
}
