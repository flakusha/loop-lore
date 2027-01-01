// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/instance-env.ts — per-instance dotenv-style env file.
//
// Reads `<instanceDir>/env` (KEY=VALUE lines) into `process.env` for keys
// that are not already set. Real process env always wins, matching the
// precedence the rest of the loader uses. This is where call-time env
// readers that bypass config (HONKBOX_API_KEY, HONKBOX_BASE_URL) get their
// values without exporting them in the launching shell.

import fs from "node:fs";
import path from "node:path";
import { resolveInstanceSlugOrNull, resolveStateRoot, type ServerBind, type StateEnv, } from "../state-dir";

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** File name inside the instance dir holding dotenv-style KEY=VALUE lines. */
export const INSTANCE_ENV_FILE = "env";

/**
 * Parse dotenv-style content into entries. Blank lines and `#` comments are
 * skipped; an optional `export ` prefix is accepted; matching single/double
 * quotes around the value are stripped. Lines without `=` or with an invalid
 * key are ignored.
 * @param content - raw file content
 * @returns parsed key/value pairs in file order
 */
export function parseInstanceEnvContent(content: string,): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  for (const rawLine of content.split("\n",)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#",)) {
      continue;
    }

    const body = line.startsWith("export ",) ? line.slice("export ".length,).trim() : line;
    const eq = body.indexOf("=",);
    if (eq <= 0) {
      continue;
    }

    const key = body.slice(0, eq,).trim();
    if (!ENV_KEY_RE.test(key,)) {
      continue;
    }

    let value = body.slice(eq + 1,).trim();
    if (value.length >= 2) {
      const quote = value[0];
      if ((quote === '"' || quote === "'") && value.endsWith(quote,)) {
        value = value.slice(1, -1,);
      }
    }

    entries.push({ key, value, },);
  }

  return entries;
}

/**
 * Load `<instanceDir>/env` into `env`, setting only keys that are currently
 * unset (real process env wins). A missing file, or an unstable instance
 * identity (ephemeral port without a pinned instance), is a silent no-op.
 * Values are never logged.
 * @param env - environment to populate (defaults to process.env)
 * @param server - resolved server bind; defaults to the stored effective bind
 * @returns the keys actually set, in file order
 */
export function loadInstanceEnvFile(
  env: StateEnv = process.env,
  server?: ServerBind,
): string[] {
  const slug = resolveInstanceSlugOrNull(env, server,);
  if (slug === null) {
    return [];
  }

  const filePath = path.join(resolveStateRoot(env,), slug, INSTANCE_ENV_FILE,);
  let content: string;
  try {
    content = fs.readFileSync(filePath, "utf8",);
  } catch {
    return [];
  }

  const loaded: string[] = [];
  for (const { key, value, } of parseInstanceEnvContent(content,)) {
    if (env[key] === undefined) {
      env[key] = value;
      loaded.push(key,);
    }
  }

  return loaded;
}
