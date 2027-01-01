// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/integrations/openwebui-import/value-helpers.ts
//
// Shared small value coercions for OpenWebUI import extractors.

/** Return the string if it is a string, else null. */
export function asString(value: unknown,): string | null {
  return typeof value === "string" ? value : null;
}

/** Trim a string value; return null for non-strings and empty/whitespace-only. */
export function asTrimmedString(value: unknown,): string | null {
  if (typeof value !== "string") { return null; }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}
