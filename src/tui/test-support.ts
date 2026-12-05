// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared helpers for the pi-tui component tests: assertions run on rendered
 * rows, so a plain SGR stripper is all that is needed.
 */

/** Remove SGR escape sequences from a rendered row. */
export function stripAnsi(row: string,): string {
  return row.replace(/\x1b\[[0-9;]*m/g, "",);
}

/** Options for {@link until}. */
export interface UntilOptions {
  /** Wall-clock budget for the wait (default 5000). */
  timeoutMs?: number;
  /**
   * Optional secondary cap on the number of polled macrotask rounds.
   * Unbounded by default: the old 500-round default WAS the defect — under
   * load 500 `setImmediate` rounds elapse in ~2ms, so the cap bound long
   * before any wall-clock deadline and the wait gave up on a chain that was
   * still waiting on real filesystem I/O.
   */
  rounds?: number;
}

/**
 * Poll `cond` across macrotask rounds until it holds, so multi-stage async
 * chains (stubbed-fetch flows, promise chains) settle deterministically
 * instead of relying on a fixed number of `tick()` rounds.
 *
 * The wait is bounded by WALL-CLOCK time, not by a round count: `tick()` is
 * a `setImmediate`, so rounds cost microseconds on an idle box and 500 of
 * them elapse in ~2ms under load. A chain that waits on real filesystem
 * I/O (`/upload` reads the file before it can fetch) therefore lost the
 * race against a round-count budget, and the caller saw an empty result
 * instead of a slow one.
 * @param cond - condition to poll
 * @param options - wall-clock budget, plus an optional round cap
 * @throws when the deadline passes (or the round cap is hit) with `cond` still false
 */
export async function until(cond: () => boolean, options: UntilOptions = {},): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const maxRounds = options.rounds ?? Number.POSITIVE_INFINITY;
  const deadline = Date.now() + timeoutMs;
  for (let round = 0; round < maxRounds; round++) {
    if (cond()) { return; }
    if (Date.now() >= deadline) { break; }
    await tick();
  }

  if (cond()) { return; }
  throw new Error(`until: condition not met within ${timeoutMs}ms`,);
}

/** Strip ANSI from every row of a render result. */
export function stripRows(rows: readonly string[],): string[] {
  return rows.map((row,) => stripAnsi(row,));
}

/**
 * Let pending promise callbacks (stubbed fetches) settle before asserting.
 * @param count - macrotask rounds to wait (default 1)
 */
export async function tick(count = 1,): Promise<void> {
  for (let i = 0; i < count; i++) {
    const { promise, resolve, } = Promise.withResolvers<void>();
    setImmediate(resolve,);
    await promise;
  }
}
