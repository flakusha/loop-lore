// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/integrations/openwebui-import/normalize-epoch.ts
//
// Shared OpenWebUI epoch normalizer. Accepts finite numbers, bigints, and
// numeric strings; truncates to integer seconds. preset-persona-extractor
// keeps its own variant (preserves fractional epochs / no bigint) because
// its call sites read snapshot values where truncation would change behavior.

/** Normalize an OpenWebUI epoch value (seconds) to an integer, or null. */
export function normalizeEpoch(value: unknown,): number | null {
  if (typeof value === "number" && Number.isFinite(value,)) { return Math.trunc(value,); }
  if (typeof value === "bigint") { return Number(value,); }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value,);
    if (Number.isFinite(n,)) { return Math.trunc(n,); }
  }
  return null;
}
