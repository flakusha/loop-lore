// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Throwaway server master key for suites that create chats or write to
 * `standard`-tier chats. New chats default to `standard`, and such writes
 * fail closed when the key is not loaded.
 */
export const TEST_SMK_CONFIG = {
  serverEncryptionKey: "0123456789abcdef".repeat(4,),
  required: false,
  compressThreshold: 128,
  compressAlgorithm: "gzip" as const,
};

/** The key-less state: suites pair this with `loadTestSmk` in `afterAll`. */
export const NO_SMK_CONFIG = { required: false, compressThreshold: 128, compressAlgorithm: "gzip" as const, };

/**
 * Load the throwaway SMK. The SMK is process-global, so every loader must
 * pair this with `clearSmk` in `afterAll`.
 */
export async function loadTestSmk(): Promise<void> {
  const { initSmk, } = await import("../crypto/smk");
  await initSmk(TEST_SMK_CONFIG,);
}

/** Restore the key-less state after a suite that loaded the test SMK. */
export async function clearSmk(): Promise<void> {
  const { initSmk, } = await import("../crypto/smk");
  await initSmk(NO_SMK_CONFIG,);
}
