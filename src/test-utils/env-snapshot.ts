// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Save/restore helper for tests that mutate `process.env`.
 *
 * Restores exactly the captured keys: a key that was unset goes back to
 * unset, a key that was set goes back to its captured value. Use at the
 * start of a test (or in `beforeEach`) and restore in `afterEach`/`finally`
 * so mutations never leak into sibling tests.
 */

/** Captured prior values for a fixed set of env keys (undefined = unset). */
export type EnvSnapshot = Record<string, string | undefined>;

/** Capture the current values of `keys`. */
export function saveEnv(keys: readonly string[],): EnvSnapshot {
  const snapshot: EnvSnapshot = {};
  for (const key of keys) {
    snapshot[key] = process.env[key];
  }

  return snapshot;
}

/** Put every captured key back to its captured value (unset stays unset). */
export function restoreEnv(snapshot: EnvSnapshot,): void {
  for (const [key, value,] of Object.entries(snapshot,)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

/** Run `fn` under `overrides`, restoring the overridden keys afterwards. */
export async function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => void | Promise<void>,
): Promise<void> {
  const saved = saveEnv(Object.keys(overrides,),);
  try {
    for (const [key, value,] of Object.entries(overrides,)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }

    await fn();
  } finally {
    restoreEnv(saved,);
  }
}
