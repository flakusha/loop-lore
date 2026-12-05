// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import fs from "node:fs";
import path from "node:path";

import { loadConfig, } from "../config/load";
import { resolveInstanceDir, type StateEnv, } from "../config/state-dir";

const TOKEN_FILE = "session.token";

/**
 * @param env - state env used to resolve the per-instance dir.
 * @returns the path of this instance's owner-only token file.
 */
export function sessionTokenPath(env: StateEnv = process.env,): string {
  return path.join(resolveInstanceDir(env,), TOKEN_FILE,);
}

/**
 * A stored login token is authoritative: login writes the state file, so it
 * must win over an older `[tui].sessionToken`. Config is only a fallback.
 * An unreadable config is not an auth failure: the state file still works.
 * @param env - state env used to resolve the per-instance dir.
 * @returns the session token, or undefined when none is stored or configured.
 */
export function readSessionToken(env: StateEnv = process.env,): string | undefined {
  const file = sessionTokenPath(env,);
  if (fs.existsSync(file,)) {
    const raw = fs.readFileSync(file, "utf8",).trim();
    if (raw !== "") { return raw; }
  }

  try {
    // Read-only lookup: no first-boot promotion into config.local.yaml.
    const config = loadConfig(process.cwd(), { skipFirstBootPromotion: true, },);
    const configured = config.tui.sessionToken;
    return configured === "" ? undefined : configured;
  } catch {
    // Broken config must not lock the CLI out of a stored session.
    return undefined;
  }
}

/**
 * Store the token owner-only in the per-instance state dir. Never rewrites
 * the user's config file — a state file is enough.
 * @param token - JWT returned by the login endpoint.
 * @param env - state env used to resolve the per-instance dir.
 * @throws {Error} When the token is blank or the file cannot be written.
 */
export function writeSessionToken(token: string, env: StateEnv = process.env,): void {
  if (token.trim() === "") { throw new Error("session token must not be empty",); }
  const file = sessionTokenPath(env,);
  fs.mkdirSync(path.dirname(file,), { recursive: true, },);
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600, },);
  fs.chmodSync(file, 0o600,);
}

/**
 * Forget the stored token. A missing file is already logged out.
 * @param env - state env used to resolve the per-instance dir.
 * @throws {Error} When an existing token file cannot be removed.
 */
export function clearSessionToken(env: StateEnv = process.env,): void {
  const file = sessionTokenPath(env,);
  if (!fs.existsSync(file,)) { return; }
  fs.unlinkSync(file,);
}
