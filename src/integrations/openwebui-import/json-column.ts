// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeJsonParse, } from "../../utils";

/**
 * Parse a JSON-encoded DB column.
 *
 * - non-string / blank => `null`
 * - valid JSON => parsed value
 * - invalid JSON => `null` by default, or the original raw string when
 *   `onInvalid` is `"raw"` (legacy plain-text fallback).
 */
export function parseJsonColumn(
  value: unknown,
  opts?: { onInvalid?: "null" | "raw" },
): unknown {
  if (typeof value !== "string" || value.trim() === "") { return null; }

  const parsed = safeJsonParse<unknown>(value,);
  if (parsed.ok) { return parsed.value; }

  return opts?.onInvalid === "raw" ? value : null;
}
