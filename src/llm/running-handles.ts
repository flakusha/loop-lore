// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/llm/running-handles.ts — in-flight handle tracking for the scheduler.
//
// Tracks handles from dispatch (not run-start) so that cancellation and
// provider forgetting can reach requests parked on limiter acquisition.

import type { InternalHandle, } from "./internal-handle";

/**
 * Per-provider set of dispatched (acquiring or running) handles.
 */
export class RunningHandles {
  readonly #byProvider = new Map<string, Set<InternalHandle<unknown>>>();
  readonly #drainWaiters = new Map<string, Array<() => void>>();

  /**
   * @param {string} provider
   * @param {InternalHandle<unknown>} handle
   * @returns {void}
   */
  track(provider: string, handle: InternalHandle<unknown>,): void {
    let set = this.#byProvider.get(provider,);
    if (!set) {
      set = new Set<InternalHandle<unknown>>();
      this.#byProvider.set(provider, set,);
    }

    set.add(handle,);
  }

  /**
   * @param {string} provider
   * @param {InternalHandle<unknown>} handle
   * @returns {void}
   */
  untrack(provider: string, handle: InternalHandle<unknown>,): void {
    const set = this.#byProvider.get(provider,);
    if (!set) { return; }
    set.delete(handle,);
    if (set.size > 0) { return; }
    const waiters = this.#drainWaiters.get(provider,);
    if (waiters) {
      this.#drainWaiters.delete(provider,);
      for (const resolve of waiters) { resolve(); }
    }
  }

  /** Resolves once no handles remain tracked for `provider`. */
  drain(provider: string,): Promise<void> {
    const set = this.#byProvider.get(provider,);
    if (!set || set.size === 0) { return Promise.resolve(); }
    const { promise, resolve, } = Promise.withResolvers<void>();
    const waiters = this.#drainWaiters.get(provider,) ?? [];
    waiters.push(resolve,);
    this.#drainWaiters.set(provider, waiters,);
    return promise;
  }

  /** Cancel every dispatched handle of `provider`; returns the handles hit. */
  /**
   * @param {string} provider
   * @param {string} reason
   * @returns {void}
   */
  cancelAll(provider: string, reason: string,): void {
    const set = this.#byProvider.get(provider,);
    if (!set) { return; }
    for (const handle of set) { handle.cancel(reason,); }
  }

  /** Find a dispatched handle by id and cancel it. */
  /**
   * @param {string} id
   * @param {string} reason
   * @returns {boolean}
   */
  cancelById(id: string, reason: string,): boolean {
    for (const set of this.#byProvider.values()) {
      for (const handle of set) {
        if (handle.id === id) {
          if (handle.isCancelled()) { return false; }
          handle.cancel(reason,);
          return true;
        }
      }
    }

    return false;
  }

  /**
   * @param {string} provider
   * @returns {void}
   */
  drop(provider: string,): void {
    this.#byProvider.delete(provider,);
  }
}
