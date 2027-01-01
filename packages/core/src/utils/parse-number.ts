// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Safe numeric parsing with NaN guards.
 *
 * Bare `parseInt`/`parseFloat` silently return `NaN` on malformed input and
 * also accept trailing garbage (`parseInt("12abc") === 12`). These helpers
 * parse strictly: the whole string must be a valid number.
 */

/** */
export type NumberResult = { ok: true; value: number } | { ok: false; error: Error };

/**
 * Parse a base-10 integer strictly: the whole string must be a valid integer.
 * @param text - Raw input to parse.
 * @returns `{ ok: true, value }` or `{ ok: false, error }`.
 */
export function safeParseInt(text: string,): NumberResult {
  const trimmed = text.trim();
  // `Number()` also accepts 0x10, 0b101, 1e3 and 1.0 - none are base-10
  // integers, so gate on the literal form before converting.
  const asNumber = /^[+-]?\d+$/.test(trimmed,) ? Number(trimmed,) : Number.NaN;
  if (!Number.isSafeInteger(asNumber,)) {
    return { ok: false, error: new TypeError(`Not a valid integer: "${text}"`,), };
  }

  return { ok: true, value: asNumber, };
}

/**
 * Parse a float strictly: the whole string must be a plain decimal number.
 * Rejects radix prefixes and non-finite values.
 * @param text - Raw input to parse.
 * @returns `{ ok: true, value }` or `{ ok: false, error }`.
 */
export function safeParseFloat(text: string,): NumberResult {
  const trimmed = text.trim();
  // Reject radix prefixes (0x/0b/0o) and other Number() forms that are not
  // decimal literals; scientific notation (1e3) stays a valid finite number.
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed,)) {
    return { ok: false, error: new TypeError(`Not a valid finite number: "${text}"`,), };
  }

  const asNumber = Number(trimmed,);
  if (!Number.isFinite(asNumber,)) {
    return { ok: false, error: new TypeError(`Not a valid finite number: "${text}"`,), };
  }

  return { ok: true, value: asNumber, };
}

/**
 * Parse a base-10 integer, falling back on invalid input.
 * @param text - Raw input to parse.
 * @param fallback - Value returned when parsing fails.
 * @returns Parsed integer or `fallback`.
 */
export function parseIntOr(text: string, fallback: number,): number {
  const result = safeParseInt(text,);
  return result.ok ? result.value : fallback;
}

/**
 * Parse a float, falling back on invalid input.
 * @param text - Raw input to parse.
 * @param fallback - Value returned when parsing fails.
 * @returns Parsed finite number or `fallback`.
 */
export function parseFloatOr(text: string, fallback: number,): number {
  const result = safeParseFloat(text,);
  return result.ok ? result.value : fallback;
}

/**
 * Coerce a value to a finite number, falling back on invalid input.
 *
 * Numeric-input sibling of `parseFloatOr`: plain `Number()` semantics apply
 * (whitespace trimmed, `0x10`/`1e3` accepted, `""` and `null` are 0), so every
 * value that coerces to a finite number round-trips unchanged; only NaN and
 * ±Infinity fall back. Pass `Number.NaN` as the fallback to keep a caller's
 * own `Number.isFinite`/integer reject branch in charge.
 * @param value - Raw input to coerce.
 * @param fallback - Value returned when the coercion is not a finite number.
 * @returns Finite number or `fallback`.
 */
export function toNumberOr(value: unknown, fallback: number,): number {
  const asNumber = Number(value,);
  return Number.isFinite(asNumber,) ? asNumber : fallback;
}
