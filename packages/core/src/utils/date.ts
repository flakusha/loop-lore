// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 320

/**
 * Date/time formatting utilities.
 *
 * Shared across logger, chat messages, story events, DB timestamps.
 * All functions use system TZ unless overridden via `tz` param or `TZ` env var.
 * @returns epoch milliseconds
 */
export function unixMs(): number {
  return Date.now();
}

/**
 * Unix epoch seconds — use for JSONL log entries.
 * @returns current epoch seconds (Math.floor of ms/1000).
 */
export function unixSec(): number {
  return Math.floor(Date.now() / 1000,);
}

/**
 * Timezone offset string e.g. "+02:00", "-05:00", "+00:00".
 *
 * Uses Intl.DateTimeFormat for IANA timezone support.
 * Falls back to getTimezoneOffset arithmetic if Intl fails or no tz given.
 * Honors Node.js `TZ` environment variable by default.
 * @param date - reference date (default: now)
 * @param tz - IANA timezone name (e.g. "Europe/Berlin")
 * @returns timezone offset string like "+02:00", "-05:00", "+00:00".
 */
export function tzOffset(date?: Date, tz?: string,): string {
  const d = date ?? new Date();

  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        timeZoneName: "longOffset",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      },).formatToParts(d,);

      const offsetPart = parts.find((p,) => p.type === "timeZoneName")?.value;
      if (offsetPart) {
        // "GMT+02:00" → "+02:00", "GMT-05:00" → "-05:00", "GMT" → "+00:00"
        const normalized = offsetPart.replace("GMT", "",);
        return normalized || "+00:00";
      }
    } catch {
      // Intl failed — fall through to getTimezoneOffset
    }
  }

  // Fallback: getTimezoneOffset returns minutes opposite sign
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin,);
  return `${sign}${String(Math.floor(abs / 60,),).padStart(2, "0",)}:${String(abs % 60,).padStart(2, "0",)}`;
}

/**
 * Zero-pad a number to a minimum width.
 * @param n - number to format
 * @param len - minimum width (default 2)
 * @returns zero-padded string.
 */
function pad(n: number, len = 2,): string {
  return String(n,).padStart(len, "0",);
}

/**
 * Format a date as ISO 8601 string with timezone offset.
 *
 * Standard style (default):
 *   "2026-07-04T14:30:00.123+02:00"
 *   — Full ISO 8601, compatible with browser Date.parse
 *   — Default for parseability across frontend/backend
 *   — NOTE: changed from "compact" to "standard" as default. Callers relying
 *     on compact output must pass `style: "compact"` explicitly.
 *
 * Compact style (opt-in):
 *   "20260704T143000.123+02:00"
 *   — No dashes in date, colon in TZ offset retained for native JS decode
 *   — Denser, sortable
 *   — NOT parseable by Date.parse() — use only for display/compact logs
 * @param options - formatting options (date, style, tz)
 * @param options.style - "standard" (default) or "compact"
 * @param options.tz - IANA timezone name (e.g., "Europe/Berlin") or offset string
 * @param options.date - Date object, timestamp, or undefined for now
 * @returns formatted ISO 8601 string (standard or compact style).
 */
export function formatTime(options?: {
  date?: Date | number;
  style?: "compact" | "standard";
  tz?: string;
},): string {
  const raw = options?.date ?? new Date();
  const d = raw instanceof Date ? raw : new Date(raw,);
  const style = options?.style ?? "standard"; // Default to standard for parseability
  const tz = options?.tz;

  // Compute time components in target timezone to match offset
  let y: number, mo: number, day: number, h: number, mi: number, s: number, ms: number;
  let offset: string;

  if (tz) {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      fractionalSecondDigits: 3,
      timeZoneName: "longOffset",
    },);

    const parts = fmt.formatToParts(d,);
    const get = (type: string,): number => Number(parts.find((p,) => p.type === type)?.value ?? 0,);

    y = get("year",);
    mo = get("month",);
    day = get("day",);
    h = get("hour",);
    mi = get("minute",);
    s = get("second",);
    ms = get("fractionalSecond",);
    const offsetRaw = parts.find((p,) => p.type === "timeZoneName")?.value ?? "GMT";
    offset = (offsetRaw.startsWith("GMT",) ? offsetRaw.slice(3,) : offsetRaw) || "+00:00";
    if (!offset.includes(":",)) {
      // Handle "+0200" → "+02:00"
      offset = offset.slice(0, 3,) + ":" + offset.slice(3,);
    }
  } else {
    y = d.getFullYear();
    mo = d.getMonth() + 1;
    day = d.getDate();
    h = d.getHours();
    mi = d.getMinutes();
    s = d.getSeconds();
    ms = d.getMilliseconds();
    offset = tzOffset(d,);
  }

  if (style === "compact") {
    // Compact: "20260704T143000.123+02:00" — denser, sortable, NOT parseable by Date
    return `${y}${pad(mo,)}${pad(day,)}T${pad(h,)}${pad(mi,)}${pad(s,)}.${pad(ms, 3,)}${offset}`;
  }

  // standard: "2026-07-04T14:30:00.123+02:00" — full ISO 8601, parseable by Date.parse()
  return `${y}-${pad(mo,)}-${pad(day,)}T${pad(h,)}:${pad(mi,)}:${pad(s,)}.${pad(ms, 3,)}${offset}`;
}

/**
 * Normalize any date representation to a native `Date`.
 *
 * Accepts a `Date`, an epoch-millisecond number, or an ISO string and delegates
 * to the native `Date` constructor — there is deliberately NO custom parser, so
 * the canonical string form (`formatTime` standard) round-trips through
 * `new Date(...)` unchanged.
 * @param input - Date, epoch ms, or ISO string. `""` → Invalid Date; `undefined` → now.
 * @returns native `Date` instance (or Invalid Date for `""`).
 */
export function toDate(input?: Date | number | string,): Date {
  if (input === "") { return new Date(Number.NaN,); }
  if (input === undefined) { return new Date(); }
  return input instanceof Date ? input : new Date(input,);
}

/**
 * SQLite `datetime('now')` text (or ISO string) → UTC ISO instant.
 *
 * Zone-less `"YYYY-MM-DD HH:MM:SS"` values are pinned to UTC; strings that
 * already carry a zone pass through. Returns `""` for empty/invalid input
 * (callers render nothing instead of 500ing the fragment).
 * @param value SQLite datetime text or ISO string.
 * @returns UTC ISO string, or `""` when unparseable.
 */
export function sqliteUtcToIso(value: string,): string {
  if (!value) { return ""; }
  let zoned = value;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value,)) {
    zoned = `${value.replace(" ", "T",)}Z`;
  } else if (!/([zZ]|[+-]\d{2}:?\d{2})$/.test(value,)) {
    return "";
  }

  const ms = Date.parse(zoned,);
  if (Number.isNaN(ms,)) { return ""; }
  return new Date(ms,).toISOString();
}

/** Output shapes supported by {@link serializeDate}. */
export type DateFormat = "unix" | "iso" | "human" | "compact";

/** Options controlling locale/region and timezone for display formatting. */
export interface DateFormatOptions {
  /** BCP-47 locale, e.g. "en-US", "de-DE", "ja-JP". Drives month/day names + order. */
  locale?: string;
  /** IANA timezone, e.g. "Europe/Berlin". Defaults to the runtime timezone. */
  tz?: string;
  /** Granularity for the `"human"` format. Defaults to `"datetime"`. */
  humanStyle?: "date" | "time" | "datetime";
}

/**
 * Human-readable, locale/region + timezone aware formatting (display only).
 *
 * The result is NOT parseable by `Date`. For storage/transport use `"unix"`
 * or `"iso"` from {@link serializeDate}.
 * @param input - Date, epoch ms, or ISO string.
 * @param options - locale/tz/humanStyle controls
 * @returns formatted display string (empty for invalid input).
 */
export function formatHuman(
  input?: Date | number | string,
  options?: DateFormatOptions,
): string {
  const d = toDate(input,);
  if (Number.isNaN(d.getTime(),)) { return ""; }

  const intlOpts: Intl.DateTimeFormatOptions = {};
  if (options?.tz) { intlOpts.timeZone = options.tz; }
  switch (options?.humanStyle ?? "datetime") {
    case "date":
      intlOpts.dateStyle = "long";
      break;
    case "time":
      intlOpts.hour = "2-digit";
      intlOpts.minute = "2-digit";
      break;
    case "datetime":
    default:
      intlOpts.dateStyle = "long";
      intlOpts.timeStyle = "short";
      break;
  }

  return new Intl.DateTimeFormat(options?.locale, intlOpts,).format(d,);
}

/**
 * Unified date serializer.
 *
 * - `"unix"`    → epoch milliseconds (`number`), the backend storage form.
 * - `"iso"`     → `yyyy-mm-ddTHH:MM:SS.ttt+/-xxtz` (native-`Date` round-trippable).
 * - `"compact"` → dense, sortable ISO variant (NOT `Date.parse`-able).
 * - `"human"`   → locale/region + timezone display string (see {@link formatHuman}).
 * @param input - Date, epoch ms, or ISO string.
 * @param format - output format (`"iso"` default).
 * @param options - locale/tz for display formats.
 * @returns formatted date (number for `"unix"`, string otherwise; `""` for invalid display input).
 */
export function serializeDate(
  input?: Date | number | string,
  format: DateFormat = "iso",
  options?: DateFormatOptions,
): number | string {
  const d = toDate(input,);
  if (Number.isNaN(d.getTime(),)) {
    // Mirror formatHuman: display formats yield "" for invalid input; unix yields NaN.
    return format === "unix" ? NaN : "";
  }

  if (format === "unix") { return d.getTime(); }
  if (format === "human") { return formatHuman(input, options,); }
  const style: "compact" | "standard" = format === "compact" ? "compact" : "standard";
  return formatTime({
    date: d,
    style,
    tz: options?.tz,
  },);
}

/**
 * Parse a date/time string into epoch milliseconds, returning `null` for any
 * value `Date.parse` can't interpret (non-string input, empty string, invalid
 * timestamp) instead of `NaN`.
 *
 * Use this before arithmetic on an unknown expiry/date string — `Date.parse`
 * silently returns `NaN` for unparseable inputs, so comparisons like
 * `parsed < Date.now()` are always false and the row is treated as "never
 * expires" rather than "expiry unparseable".
 * @param input - value to parse; anything non-string returns `null`.
 * @returns epoch milliseconds, or `null` if the input is not a parseable date.
 */
export function parseExpiryMs(input: unknown,): number | null {
  if (typeof input !== "string" || input.length === 0) { return null; }
  const parsed = Date.parse(input,);
  return Number.isNaN(parsed,) ? null : parsed;
}

/**
 * Calculate age in whole years from a birth date string.
 * Shared by the age gate (`src/age-gate/service.ts`) and formerly the NSFW
 * gate — one implementation so both gates cannot drift.
 * @param birthDate - birth date string parseable by {@link toDate}.
 * @returns age in years, or null when birthDate is not a valid date.
 */
export function calculateAge(birthDate: string,): number | null {
  const birth = toDate(birthDate,);
  if (Number.isNaN(birth.getTime(),)) { return null; }
  // Canonical date-only strings parse as UTC midnight; reading local
  // calendar fields would shift the birthday by a day on offset hosts.
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - birth.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < birth.getUTCDate())) {
    age--;
  }

  return age;
}
