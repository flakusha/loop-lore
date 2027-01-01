// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Operand parsing for numeric and date fields (units, ratios, calendar checks).
 */
import type { DslFieldSpec, } from "./registry";
import type { DslValue, } from "./types";

const NUMBER = /^(\d+(?:\.\d+)?)([a-z]*)$/;
const RATIO = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,];

/**
 * Parse one operand of a numeric or date field.
 * @param spec - registry entry
 * @param raw - operand text as typed
 * @returns the operand, or null when it is not a valid number/date for this field
 */
export function parseOperand(spec: DslFieldSpec, raw: string,): DslValue | null {
  if (spec.kind === "date") {
    const m = DATE.exec(raw,);
    if (!m) { return null; }
    const year = Number(m[1],);
    const month = Number(m[2],);
    const day = Number(m[3],);
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const maxDay = month === 2 ? (leap ? 29 : 28) : MONTH_DAYS[month - 1] ?? 0;
    if (day < 1 || day > maxDay) { return null; }
    return { raw, date: raw, };
  }

  const text = raw.toLowerCase();
  const ratio = RATIO.exec(text,);
  if (ratio) {
    const divisor = Number(ratio[2],);
    if (divisor === 0) { return null; }
    const value = Number(ratio[1],) / divisor;
    if (spec.integer === true && !Number.isSafeInteger(value,)) { return null; }
    return Number.isFinite(value,) ? { raw, number: value, } : null;
  }

  const m = NUMBER.exec(text,);
  if (!m) { return null; }
  const suffix = m[2] ?? "";
  let factor = 1;
  if (suffix.length > 0) {
    const unit = spec.units?.[suffix];
    if (unit === undefined) { return null; }
    factor = unit;
  }

  const value = Number(m[1],) * factor;
  // Overflow/NaN is a `bad-range`, never a silent coercion (plan A §5).
  if (!Number.isFinite(value,) || Math.abs(value,) > Number.MAX_SAFE_INTEGER) { return null; }
  // Integer fields (width:/height:): 10.5 can never match an integer
  // column; reject as a bad value instead of silently never-matching.
  if (spec.integer === true && !Number.isSafeInteger(value,)) { return null; }
  return { raw, number: value, };
}
