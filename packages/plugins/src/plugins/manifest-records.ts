// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shape-only checks for manifest entrypoints and install/update records.
 * Kept apart from the main validator to stay inside the file-size budget.
 * @module plugin-manifest-records
 */

import { PLUGIN_CAPABILITIES, } from "./types";

/** Whether `value` is one of a fixed string vocabulary. */
export function isOneOf(values: readonly string[], value: unknown,): boolean {
  return typeof value === "string" && values.includes(value,);
}

/** Each entrypoint names an extension point and a module path. */
export function checkEntrypoints(value: unknown, errors: string[],): void {
  if (value === undefined) return;
  if (!Array.isArray(value,)) {
    errors.push("entrypoints must be an array",);
    return;
  }

  for (const [i, entry,] of value.entries()) {
    if (typeof entry !== "object" || entry === null) {
      errors.push(`entrypoints[${i}] must be an object`,);
      continue;
    }

    if (!isOneOf(PLUGIN_CAPABILITIES, entry.capability,)) {
      errors.push(`entrypoints[${i}].capability must be a known PluginCapability`,);
    }

    if (typeof entry.path !== "string" || entry.path.length === 0) {
      errors.push(`entrypoints[${i}].path must be a non-empty string`,);
    }
  }
}

/** Install source records carry an origin and a non-empty source label. */
export function checkInstallSource(value: unknown, errors: string[],): void {
  if (value === undefined) return;
  if (typeof value !== "object" || value === null) {
    errors.push("installSource must be an object",);
    return;
  }

  const source = value as Record<string, unknown>;
  if (!isOneOf(["core", "community", "local",], source.origin,)) {
    errors.push("installSource.origin must be core, community or local",);
  }

  if (typeof source.source !== "string" || source.source.length === 0) {
    errors.push("installSource.source must be a non-empty string",);
  }
}

/** Update notices carry the version they announce. */
export function checkUpdateNotice(value: unknown, errors: string[],): void {
  if (value === undefined) return;
  if (typeof value !== "object" || value === null) {
    errors.push("updateNotice must be an object",);
    return;
  }

  const notice = value as Record<string, unknown>;
  if (typeof notice.version !== "string" || notice.version.length === 0) {
    errors.push("updateNotice.version must be a non-empty string",);
  }
}

/** Coerce a value into a frozen array of unique non-empty tool ids, or undefined. */
export function asSandboxDeclaredToolIds(value: unknown,): readonly string[] | undefined {
  if (!Array.isArray(value,)) return undefined;
  if (value.length === 0) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) return undefined;
    if (seen.has(item,)) return undefined;
    seen.add(item,);
    out.push(item,);
  }

  return Object.freeze(out,);
}

/** Read the declared sandbox tool ids from a manifest (frozen snapshot). */
export function getDeclaredSandboxTools(manifest: import("./types").PluginManifest | undefined,): readonly string[] {
  const m = (manifest && typeof manifest === "object") ? (manifest as unknown as Record<string, unknown>) : undefined;
  const sandbox = m?.sandbox;
  const tools = (sandbox && typeof sandbox === "object") ? (sandbox as Record<string, unknown>).tools : undefined;
  const ids = asSandboxDeclaredToolIds(tools,);
  return Object.freeze(ids ? [...ids,] : [],);
}

/** Validate sandbox declarations, pushing errors for malformed values. */
export function checkSandboxDeclarations(value: unknown, errors: string[],): void {
  if (value === undefined) return;
  if (typeof value !== "object" || value === null || Array.isArray(value,)) {
    errors.push("sandbox must be an object",);
    return;
  }

  const sandbox = value as Record<string, unknown>;
  if (sandbox.tools !== undefined) {
    const ids = asSandboxDeclaredToolIds(sandbox.tools,);
    if (ids === undefined) {
      errors.push("sandbox.tools must be an array of unique non-empty strings",);
    }
  }
}
