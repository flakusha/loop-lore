// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared Utilities
 *
 * Common helpers used across modules — uid generation,
 * error formatting, and other general-purpose functions.
 */
import { randomBytes, randomUUID, } from "node:crypto";

// ── Safe JSON (re-exported from no-dep sub-module) ──────────

export type { JsonResult, SafeJsonStringifyOptions, } from "./utils/safe-json";
export {
  extractJsonObject,
  isJsonString,
  jsonParseOr,
  jsonStringifyOr,
  parseJsonList,
  safeJsonParse,
  safeJsonStringify,
  safeResponseJson,
} from "./utils/safe-json";

// ── Safe Fetch ──────────────────────────────────────────────

export type { FetchAuth, FetchFailure, FetchResult, SafeFetchOptions, } from "./utils/safe-fetch";
export { proxyForUrl, safeFetch, safeFetchWithRetry, } from "./utils/safe-fetch";

// ── Numeric Clamping ──────────────────────────────────────────
//
// Re-exported from the no-dep clamp sub-module. Used to defensively
// Bound parsed numeric input (e.g. LLM confidence scores contractually
// in `[0, 1]`) so downstream heuristics that branch on the value
// cannot be tricked by out-of-range or non-finite input.
export { clamp, clampUnit, } from "./utils/clamp";

/**
 * Clamp a candidate value into `[0, 1]`; anything not a finite number is `0`.
 * @param value - candidate number
 * @returns `value` clamped to `[0, 1]`, or `0` when not a finite number.
 */
export function clamp01(value: unknown,): number {
  return typeof value === "number" && Number.isFinite(value,) ? Math.min(1, Math.max(0, value,),) : 0;
}

// ── Content Hash (dedup substrate, no callers wired yet) ────

export type { DuplicateEntry, } from "./utils/content-hash";
export { contentHash, dedupeByHash, } from "./utils/content-hash";

// ── Safe Buffer ─────────────────────────────────────────────

// NOTE: safe-buffer functions (safeFromBase64, safeToBase64, safeCompress, etc.)
// must NOT be re-exported here — they depend on node:zlib which breaks
// the browser build (--target browser). Import directly from "./utils/safe-buffer".

// ── ID Generation ─────────────────────────────────────────────

/** Create a DB-safe UUID string (v4, RFC 4122)
 * @returns RFC 4122 v4 UUID string. */
export const uid = (): string => randomUUID();
/** Create a cryptographically secure random token (32 hex chars = 128 bits)
 * @returns 32-char hex token (128 bits of entropy). */
export const secureToken = (): string => randomBytes(16,).toString("hex",);
// ── Record Narrowing ───────────────────────────────────────────

/**
 * Confirm an unknown value is a plain object (not null, not an array).
 * @param value - any unknown value
 * @returns true when the value is a non-null, non-array object
 */
export function isRecord(value: unknown,): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value,);
}

/**
 * Narrow an unknown value to an object view, or undefined.
 * @param value - unknown JSON value
 * @returns an object view, or undefined
 */
export function asRecord(value: unknown,): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : undefined;
}

/**
 * Narrow an unknown value to a non-empty string, or undefined.
 * @param value - unknown JSON value
 * @returns a non-empty string, or undefined
 */
export function asString(value: unknown,): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Narrow an unknown value to a finite number, or undefined.
 * @param value - unknown JSON value
 * @returns a finite number, or undefined
 */
export function asNumber(value: unknown,): number | undefined {
  return typeof value === "number" && Number.isFinite(value,) ? value : undefined;
}

/**
 * Resolve after `ms` milliseconds.
 * @param ms - delay in milliseconds
 * @returns a promise resolving after ms
 */
export function sleep(ms: number,): Promise<void> {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setTimeout(resolve, ms,);
  return promise;
}

// ── Error Helpers ─────────────────────────────────────────────

/**
 * Extract a safe Error object from an unknown thrown value
 * @param error - any thrown value
 * @returns Error instance (coerced via `new Error(String(...))` when not already an Error).
 */
export function asError(error: unknown,): Error {
  return error instanceof Error ? error : new Error(String(error,),);
}

/**
 * Extract error message string from an unknown thrown value
 * @param error - any thrown value
 * @returns error message string (`"Unknown error"` fallback for non-Error values).
 */
export function toErrorMessage(error: unknown,): string {
  return error instanceof Error ? error.message : "Unknown error";
}

// ── Exhaustiveness Checking ───────────────────────────────────

/**
 * Assert that a value is `never` — used in switch default cases
 * to guarantee all enum/union variants are handled at compile time.
 * @param value - value asserted as never (TS exhaustiveness marker)
 * @throws {Error} `"Unhandled case: <json>"` always (function returns never).
 * @returns {never}
 */
export function assertNever(value: never,): never {
  let rendered: string;
  try {
    rendered = JSON.stringify(value,) ?? String(value,);
  } catch {
    // Circular values make JSON.stringify throw — fall back to a plain string
    // so the message stays readable.
    rendered = String(value,);
  }

  throw new Error(`Unhandled case: ${rendered}`,);
}
