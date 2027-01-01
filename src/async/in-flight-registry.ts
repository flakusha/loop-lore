// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * in-flight-registry.ts — the neutral interrupt contract shared by async
 * domains: one abortable entry per in-flight unit plus the cancellable child
 * jobs it owns. Modelled on the chat generation tracker
 * (`src/generation/cancellation-tracker`) without importing it: generation
 * keeps its own record shape, and this module is the abort + child fan-out
 * both domains can consume.
 */

/** A job a parent owns; `cancel` is sync or async and may reject. */
export interface CancellableChild {
  /** Stable child id (session id, job id). */
  id: string;
  /** Coarse kind for logs/audit (`harness-session`, `tts`, ...). */
  kind: string;
  /** Stop the child. A throw or rejection is isolated by the fan-out. */
  cancel(): void | Promise<void>;
}

/** One in-flight unit: its abort signal and the children it owns. */
export interface InFlightEntry {
  /** Fires on interrupt; children may subscribe for cooperative stops. */
  readonly abortController: AbortController;
  /** Registered children, keyed by id. */
  readonly children: Map<string, CancellableChild>;
}

/** Create an empty entry. */
export function createInFlightEntry(): InFlightEntry {
  return { abortController: new AbortController(), children: new Map(), };
}

/**
 * Register a child on an entry.
 * @param entry - the owning in-flight unit
 * @param child - the cancellable child
 * @returns the unregister function (idempotent, identity-checked)
 */
export function registerChild(entry: InFlightEntry, child: CancellableChild,): () => void {
  entry.children.set(child.id, child,);
  return () => {
    if (entry.children.get(child.id,) === child) { entry.children.delete(child.id,); }
  };
}

/**
 * Abort the entry and fan out to every child with per-child isolation: one
 * failing child never prevents the rest from being torn down.
 * @param entry - the unit to interrupt
 * @param reason - abort reason handed to the signal
 * @param onError - receives each isolated failure
 */
export async function interruptEntry(
  entry: InFlightEntry,
  reason: unknown,
  onError?: (child: CancellableChild, error: unknown,) => void,
): Promise<void> {
  entry.abortController.abort(reason,);
  const children = [...entry.children.values(),];
  entry.children.clear();
  await Promise.allSettled(children.map(async (child,) => {
    try {
      await child.cancel();
    } catch (error) {
      onError?.(child, error,);
    }
  },),);
}
