// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `[tui].keymap` override validation (pi-tui): unknown action ids and invalid
 * values are warned about and ignored; on duplicate keys the last binding
 * wins. Extracted from `app-keys.ts` so that file stays within its size
 * budget; `setTuiKeymap` there delegates to {@link applyTuiKeymapOverrides}.
 */

import { getLogger, } from "../logger";
import type { KeyId, } from "./pi";

let keymapOverrides: Readonly<Record<string, KeyId>> = {};

/**
 * Validate raw `[tui].keymap` overrides against the known action ids.
 * @param overrides - raw action-id to key-descriptor pairs from config
 * @param knownActions - action ids the shell recognizes
 * @returns the accepted overrides, with duplicates resolved last-wins
 */
export function validateTuiKeymapOverrides(
  overrides: Readonly<Record<string, string>>,
  knownActions: readonly string[],
): Record<string, KeyId> {
  const validated: Record<string, KeyId> = {};
  const ownerByKey = new Map<string, string>();
  for (const [action, key,] of Object.entries(overrides,)) {
    if (!knownActions.includes(action,)) {
      getLogger().warn(`tui: ignoring unknown [tui].keymap action "${action}"`,);
      continue;
    }

    if (typeof key !== "string" || key.trim() === "") {
      getLogger().warn(`tui: ignoring invalid [tui].keymap key for "${action}"`,);
      continue;
    }

    const previous = ownerByKey.get(key,);
    if (previous !== undefined && previous !== action) {
      getLogger().warn(
        `tui: [tui].keymap key "${key}" bound to both "${previous}" and "${action}"; keeping "${action}"`,
      );

      delete validated[previous];
    }

    validated[action] = key as KeyId;
    ownerByKey.set(key, action,);
  }

  return validated;
}

/**
 * Apply validated `[tui].keymap` overrides as the live keymap.
 * @param overrides - raw action-id to key-descriptor pairs from config
 * @param knownActions - action ids the shell recognizes
 */
export function applyTuiKeymapOverrides(
  overrides: Readonly<Record<string, string>> | undefined,
  knownActions: readonly string[],
): void {
  keymapOverrides = validateTuiKeymapOverrides(overrides ?? {}, knownActions,);
}

/**
 * The live override for one action, if configured.
 * @param action - global action id
 * @returns the overridden key descriptor, or undefined for shipped defaults
 */
export function keymapOverrideFor(action: string,): KeyId | undefined {
  return keymapOverrides[action];
}
