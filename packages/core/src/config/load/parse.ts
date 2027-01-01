// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/parse.ts — Config parsing & object helpers
import { jsonStringifyOr, safeJsonParse, } from "../../utils";

/**
 * @param base
 * @param overrides
 * @returns T
 */
export function deepMerge<T extends object,>(base: T, overrides: Partial<T> | Record<string, unknown>,): T {
  const result = { ...base, };
  // Single documented boundary: generic T may be an interface without an
  // index signature, so writes go through one record view of the copy.
  const resultRecord = result as Record<string, unknown>;
  const overrideRecord = overrides as Record<string, unknown>;
  for (const key of Object.keys(overrideRecord,)) {
    const value = overrideRecord[key];
    if (value !== undefined) {
      const baseValue = (base as Record<string, unknown>)[key];
      const isObject = typeof value === "object" &&
        value != null &&
        !Array.isArray(value,) &&
        typeof baseValue === "object" &&
        baseValue != null;

      resultRecord[key] = isObject
        ? deepMerge(baseValue as Record<string, unknown>, value as Record<string, unknown>,)
        : value;
    }
  }

  return result;
}

/** Path segments that could mutate Object.prototype when assigned. */
const UNSAFE_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype",],);

/**
 * Set a dotted config path, creating intermediate objects as needed.
 * Rejects prototype-pollution segments before any write.
 * @param object
 * @param path
 * @param value
 * @throws {Error} when a segment is a prototype-pollution key
 * @returns void
 */
export function setByPath(object: Record<string, unknown>, path: string, value: unknown,): void {
  const parts = path.split(".",);
  if (parts.some((part,) => UNSAFE_PATH_SEGMENTS.has(part,))) {
    throw new Error(`Unsafe config path: ${path}`,);
  }

  let current = object;
  for (let index = 0; index < parts.length - 1; index++) {
    const part = parts[index];
    if (!Object.hasOwn(current, part!,) || typeof current[part!] !== "object" || current[part!] === null) {
      current[part!] = {};
    }

    current = current[part!] as Record<string, unknown>;
  }

  current[parts.at(-1,) as string] = value;
}

/**
 * Parse a numeric scalar, falling back on blank, non-finite or below-minimum
 * values. Keeps malformed env input from reaching numeric config fields.
 * @param value - raw env or config scalar
 * @param fallback - value used when the scalar is unusable
 * @param min - smallest accepted value (default: no lower bound)
 */
export function parseFiniteNumber(
  value: string,
  fallback: number,
  min = Number.NEGATIVE_INFINITY,
): number {
  if (value.trim() === "") { return fallback; }
  const parsed = Number(value,);
  return Number.isFinite(parsed,) && parsed >= min ? parsed : fallback;
}

/**
 * @param value
 * @param targetType
 * @returns void
 */
export function coerceValue(value: string, targetType: string,): unknown {
  if (targetType === "number") { return parseFiniteNumber(value, 0,); }
  if (targetType === "boolean") {
    switch (value.trim().toLowerCase()) {
      case "true":
      case "1":
      case "on":
      case "yes": {
        return true;
      }

      case "false":
      case "0":
      case "off":
      case "no": {
        return false;
      }

      default: {
        // A boolean path must never receive a raw string: reject unknown literals.
        throw new Error(`Cannot coerce ${jsonStringifyOr(value,)} to boolean`,);
      }
    }
  }

  if (targetType === "array") {
    const trimmed = value.trim();
    if (trimmed === "") { return []; }
    if (trimmed.startsWith("[",)) {
      const parsed = safeJsonParse<unknown>(trimmed,);
      if (!parsed.ok) {
        throw new Error(`Cannot coerce ${jsonStringifyOr(value,)} to array: ${parsed.error.message}`,);
      }

      if (!Array.isArray(parsed.value,)) {
        throw new Error(`Cannot coerce ${jsonStringifyOr(value,)} to array`,);
      }

      return parsed.value;
    }

    return trimmed.split(",",).map((entry,) => entry.trim()).filter((entry,) => entry !== "");
  }

  return value;
}

/**
 * @param object
 * @param configPath
 * @returns void
 */
export function getTypeOfPath(object: Record<string, unknown>, configPath: string,): string {
  const parts = configPath.split(".",);
  let current: unknown = object;
  for (const part of parts) {
    if (typeof current !== "object" || current === null) { return "string"; }
    current = (current as Record<string, unknown>)[part];
  }

  return Array.isArray(current,) ? "array" : typeof current;
}

/**
 * @param content
 * @param extension
 * @throws {Error} If the file extension is unknown.
 * @returns {Record<string, unknown>}
 */
// TODO(env): bun-only — Bun.YAML/Bun.TOML are the config parser resolution point; add node parsers here when a node target lands.
export function parseFileContent(content: string, extension: string,): Record<string, unknown> {
  if (extension === "yaml" || extension === "yml") {
    return Bun.YAML.parse(content,) as Record<string, unknown>;
  }

  if (extension === "toml") {
    return Bun.TOML.parse(content,) as Record<string, unknown>;
  }

  throw new Error(`Unknown config file extension: .${extension}`,);
}

/**
 * Recursively strip empty-string and null leaf values so they revert to schema
 * defaults. This prevents user typos (e.g. `port: ""`) from overriding defaults.
 * Only affects scalar leaves; empty arrays/objects are preserved.
 * @param {Record<string, unknown>} obj
 * @returns {Record<string, unknown>}
 */
export function normalizeConfig(obj: Record<string, unknown>,): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value,] of Object.entries(obj,)) {
    if (value === null || value === "") { continue; }
    if (typeof value === "object" && !Array.isArray(value,)) {
      result[key] = normalizeConfig(value as Record<string, unknown>,);
    } else {
      result[key] = value;
    }
  }

  return result;
}
