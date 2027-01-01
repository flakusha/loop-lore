// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * @param value - unknown JSON value
 * @returns a cloned plain-object view without asserting a shape
 */
export function cloneRecord(value: unknown,): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value,)) { return undefined; }
  return Object.fromEntries(Object.entries(value,),);
}
