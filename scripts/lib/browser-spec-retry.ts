// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Run a browser spec, and once more only if the first attempt failed.
 *
 * The browser baseline gate is load-sensitive: a saturated box starves a
 * spec's own waits (navigation mid-redirect, layout before settle, a DB row
 * read before commit), and the same spec passes in isolation. One retry in a
 * fresh process absorbs that flutter; a second failure is treated as real.
 *
 * @param run - Spawns one spec attempt and resolves with its exit code.
 * @param onRetry - Called with the first attempt's exit code before the retry,
 *   so the caller can log it.
 * @returns The exit code that decides the spec's fate: the first attempt's
 *   when it passed, otherwise the retry's.
 */
export async function runWithOneRetry(
  run: () => Promise<number>,
  onRetry: (firstExitCode: number,) => void,
): Promise<number> {
  const firstExitCode = await run();
  if (firstExitCode === 0) { return firstExitCode; }
  onRetry(firstExitCode,);
  return await run();
}
