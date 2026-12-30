// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Evict finished in-memory jobs past the TTL and bound the map size.
 * Runs without timers on the store's read/write paths; live jobs (no
 * completion timestamp) are never evicted. When over the cap, the oldest
 * finished job is evicted first; Map insertion order breaks timestamp ties.
 * @param jobs - in-memory job store keyed by job id
 * @param completedAtMs - completion timestamp in ms, or null/undefined while live
 * @param opts - retention TTL and hard job count cap
 * @param now - current time (injectable for tests)
 */
export function pruneFinishedJobs<K extends string, T,>(
  jobs: Map<K, T>,
  completedAtMs: (job: T,) => number | null | undefined,
  opts: { ttlMs: number; maxJobs: number },
  now = new Date(),
): void {
  const cutoff = now.getTime() - opts.ttlMs;
  for (const [id, job,] of jobs) {
    const completed = completedAtMs(job,);
    if (completed != null && completed < cutoff) {
      jobs.delete(id,);
    }
  }

  while (jobs.size > opts.maxJobs) {
    let oldestId: K | undefined;
    let oldestAt = Infinity;
    for (const [id, job,] of jobs) {
      const at = completedAtMs(job,) ?? Infinity;
      if (at < oldestAt) {
        oldestAt = at;
        oldestId = id;
      }
    }

    if (oldestId === undefined) { break; }
    jobs.delete(oldestId,);
  }
}
