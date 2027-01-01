// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Tables that must never be imported/exported as row data. */
export const DENIED_SECRET_TABLES = new Set([
  "auth",
  "api_key",
  "oauth_session",
  "auth_session",
],);

/** Columns denied per table (case-insensitive key match at call site). */
export const DENIED_SECRET_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  auth: ["password", "mfa", "session_stamp", "email", "id",],
  api_key: ["key",],
  oauth_session: ["token", "refresh_token", "access_token", "id",],
  auth_session: ["token", "session_id", "id",],
  user: ["email", "password", "api_key", "oauth", "mfa", "session_stamp",],
};

const SECRET_CONFIG_KEY_PATTERNS: readonly RegExp[] = [
  /api[_.-]?key/i,
  /secret/i,
  /password/i,
  /(^|[_.-])token([_.-]|$)/i,
  /credential/i,
  /cookie/i,
  /(^|[_.-])mfa([_.-]|$)/i,
  /session/i,
  /private[_.-]?key/i,
  /client[_.-]?secret/i,
];

/** Returns true when a config key is secret-bearing and must not be imported. */
export function isDeniedConfigKey(key: string,): boolean {
  return SECRET_CONFIG_KEY_PATTERNS.some((pattern,) => pattern.test(key,));
}

/** Returns true when a whole table is denied at the read boundary. */
export function isDeniedSecretTable(table: string,): boolean {
  return DENIED_SECRET_TABLES.has(table.toLowerCase(),);
}

/** Returns true when a column is denied for a given table. */
export function isDeniedSecretColumn(table: string, column: string,): boolean {
  const denied = DENIED_SECRET_COLUMNS[table.toLowerCase()];
  if (!denied) { return false; }
  return denied.includes(column.toLowerCase(),);
}

/**
 * Drops denied columns from a row object. For denied tables, returns an empty
 * object (caller should skip the row entirely).
 */
export function omitDeniedColumns(
  table: string,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const normalized = table.toLowerCase();
  if (isDeniedSecretTable(normalized,)) { return {}; }
  const denied = new Set((DENIED_SECRET_COLUMNS[normalized] ?? []).map((c,) => c.toLowerCase()),);
  if (denied.size === 0) { return { ...row, }; }
  const out: Record<string, unknown> = {};
  for (const [key, value,] of Object.entries(row,)) {
    if (!denied.has(key.toLowerCase(),)) { out[key] = value; }
  }

  return out;
}

/**
 * Redacts an absolute home path prefix from a string.
 * Default home: `process.env.HOME`. Pass `null` to disable.
 */
export function redactHomePath(value: string, homePath?: string | null,): string {
  const home = homePath === undefined ? process.env.HOME : homePath;
  if (!home || !path.isAbsolute(home,)) { return value; }
  const normalizedHome = home.endsWith(path.sep,) ? home.slice(0, -1,) : home;
  if (!value.includes(normalizedHome,)) { return value; }
  // Replace `/home/user` and `/home/user/...` with `~` / `~/...`
  return value.split(normalizedHome,).join("~",);
}

/** Redacts home path segments inside all manifest string fields/arrays. */
export function redactManifestPaths<T,>(value: T, homePath?: string | null,): T {
  if (typeof value === "string") { return redactHomePath(value, homePath,) as T; }
  if (Array.isArray(value,)) {
    return value.map((entry,) => redactManifestPaths(entry, homePath,)) as T;
  }

  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v,] of Object.entries(value as Record<string, unknown>,)) {
      out[k] = redactManifestPaths(v, homePath,);
    }

    return out as T;
  }

  return value;
}

export class OpenWebUiImportError extends Error {
  constructor(message: string, detail?: string,) {
    super(detail ? `${message}: ${detail}` : message,);
    this.name = "OpenWebUiImportError";
  }
}

/**
 * Resolve and require a source root directory. Rejects missing/non-dir roots.
 * @throws {OpenWebUiImportError} When the path is missing, inaccessible, or not a directory/webui.db file.
 */
export function resolveSourceRoot(inputPath: string,): string {
  if (!inputPath || !inputPath.trim()) {
    throw new OpenWebUiImportError("OpenWebUI source path is required",);
  }

  const resolved = path.resolve(inputPath,);
  let real: string;
  try {
    real = fs.realpathSync(resolved,);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new OpenWebUiImportError(
        `OpenWebUI source path does not exist: ${resolved}`,
      );
    }

    throw new OpenWebUiImportError(`OpenWebUI source path is not accessible: ${resolved}`,);
  }

  const st = fs.statSync(real,);
  if (st.isDirectory()) { return real; }
  // Convenience: allow passing the webui.db file path directly.
  if (st.isFile() && path.basename(real,) === "webui.db") {
    return path.dirname(real,);
  }

  throw new OpenWebUiImportError(
    `OpenWebUI source path must be a directory or a webui.db file: ${real}`,
  );
}

/**
 * Resolve a path inside a trusted source root. Rejects traversal/symlink escape.
 * The target may not exist (for optional files); when it exists its realpath is
 * checked.
 * @throws {OpenWebUiImportError} When the path escapes the trusted source root.
 */
export function resolvePathWithinRoot(root: string, target: string,): string {
  const realRoot = fs.realpathSync(root,);
  const resolved = path.resolve(realRoot, target,);
  const rel = path.relative(realRoot, resolved,);
  if (rel.startsWith("..",) || path.isAbsolute(rel,)) {
    throw new OpenWebUiImportError("Path escapes OpenWebUI source root",);
  }

  if (fs.existsSync(resolved,)) {
    const realTarget = fs.realpathSync(resolved,);
    const realRel = path.relative(realRoot, realTarget,);
    if (realRel.startsWith("..",) || path.isAbsolute(realRel,)) {
      throw new OpenWebUiImportError("Path escapes OpenWebUI source root",);
    }

    return realTarget;
  }

  return resolved;
}

/** Default home path for redaction; exported for tests/config. */
export function defaultRedactHomePath(): string | null {
  return process.env.HOME ?? os.homedir() ?? null;
}
