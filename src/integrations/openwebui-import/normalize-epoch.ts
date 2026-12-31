// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/integrations/openwebui-import/normalize-epoch.ts
//
// Shared OpenWebUI epoch normalizer. Accepts finite numbers, bigints, and
// numeric strings; truncates to integer seconds by default. Callers that need
// to preserve legacy/local behavior pass explicit options (e.g. preset-persona
// keeps fractional epochs and rejects bigint).

export interface NormalizeEpochOptions {
  /** Truncate fractional epochs to integer seconds. Default: true. */
  truncate?: boolean;
  /** Accept bigint values. Default: true. */
  acceptBigint?: boolean;
}

/** Normalize an OpenWebUI epoch value (seconds) to a number, or null. */
export function normalizeEpoch(
  value: unknown,
  options?: NormalizeEpochOptions,
): number | null {
  const truncate = options?.truncate ?? true;
  const acceptBigint = options?.acceptBigint ?? true;
  if (typeof value === "number" && Number.isFinite(value,)) {
    return truncate ? Math.trunc(value,) : value;
  }

  if (acceptBigint && typeof value === "bigint") { return Number(value,); }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value,);
    if (Number.isFinite(n,)) { return truncate ? Math.trunc(n,) : n; }
  }

  return null;
}
