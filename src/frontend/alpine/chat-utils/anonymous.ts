// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import type { ChatState, } from "../types";

/** */
export type ChatUtilsAnonymous = Partial<ChatState> & ThisType<ChatState>;

/** Cache for anonymous mode status — mutable module singleton */
// eslint-disable-next-line import/no-mutable-exports
export let _anonymousModeEnabled = false;

/**
 * Check if anonymous mode is enabled on the server.
 * Caches the result after first check.
 * @returns {Promise<void>}
 */
export async function initAnonymousModeCheck(): Promise<void> {
  try {
    const res = await apiFetch("/api/v1/encryption/status", { headers: { Accept: "application/json", }, },);
    if (res.ok) {
      const data = await safeResponseJson(res,) as Record<string, any>;
      if (data === null) {
        throw new Error("Malformed JSON response",);
      }

      _anonymousModeEnabled = data.anonymousMode ?? false;
    } else {
      _anonymousModeEnabled = false;
    }
  } catch {
    _anonymousModeEnabled = false;
  }
}

/**
 * Get cached anonymous mode status.
 * @returns {boolean}
 */
export function isAnonymousMode(): boolean {
  return _anonymousModeEnabled;
}
