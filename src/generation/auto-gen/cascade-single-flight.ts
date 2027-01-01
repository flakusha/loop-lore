// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * In-process single-flight guard for group-chat cascades (R32).
 *
 * Fire-and-forget cascade triggers can overlap for the same chat: a second
 * cascade would spawn a duplicate `triggerAutoGeneration`, whose parent-scoped
 * cancel aborts the first cascade's in-flight generation. Same-chat triggers
 * coalesce onto the active cascade promise instead.
 *
 * A deeper-depth trigger is the chained continuation fired from inside the
 * active cascade's own generation (post-store/story-mode pass the generating
 * turn's cascade depth + 1), so it supersedes the lock instead of coalescing
 * into the parent; the parent's `finally` leaves the superseded entry alone.
 *
 * ponytail: process-local Map — single server instance only. Two server
 * instances can still run one cascade each for the same chat. Add a DB lease
 * (or a per-chat row lock) if multi-instance deployment ever needs it.
 */
interface ActiveCascade {
  promise: Promise<void>;
  depth: number;
}

const activeCascades = new Map<string, ActiveCascade>();

/**
 * Run a cascade body at most once per chat at a time.
 * @param chatId - Chat whose cascade is being triggered.
 * @param depth - Cascade depth of this trigger; deeper than the active
 *   cascade means the chained continuation from that cascade's generation.
 * @param run - Cascade body to execute.
 * @returns The active cascade's completion when coalesced, else `run`'s.
 */
export function runCascadeSingleFlight(
  chatId: string,
  depth: number,
  run: () => Promise<void>,
): Promise<void> {
  const active = activeCascades.get(chatId,);
  if (active && depth <= active.depth) {
    return active.promise;
  }

  const entry: ActiveCascade = { depth, promise: Promise.resolve(), };
  entry.promise = (async () => {
    // Yield first so `activeCascades.set` below happens before `run` can
    // throw synchronously and unwind `finally`.
    await Promise.resolve();
    try {
      await run();
    } finally {
      if (activeCascades.get(chatId,) === entry) {
        activeCascades.delete(chatId,);
      }
    }
  })();

  activeCascades.set(chatId, entry,);
  return entry.promise;
}
