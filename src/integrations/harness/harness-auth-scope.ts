// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * harness-auth-scope.ts — the auth-store directory of ONE harness thread,
 * for ONE profile.
 *
 * Harness binaries keep their own login under HOME and the XDG config/data
 * dirs. A thread child therefore points at a private dir inside its thread
 * root; it never inherits the server's account.
 *
 * Scope: ONE account per (thread root, profile). There is no global or shared
 * account, and no cross-thread reuse. Unpinned turns use the `default` scope.
 * Terminal auth stays out-of-band (vendor CLI login) by default; opt-in is off.
 *
 * // ponytail: filename-safe profile segments instead of hashed ids — ceiling:
 * on a case-insensitive filesystem, names differing only in case collide.
 */

import { isAbsolute, join, relative, resolve, } from "node:path";

/** The typed resolution result; refusals are values, never thrown. */
export type HarnessAuthScopeResult =
  | {
    readonly ok: true;
    /** The private auth HOME, absolute and inside the thread root. */
    readonly home: string;
    /** XDG config dir under the auth HOME. */
    readonly configDir: string;
    /** XDG data dir under the auth HOME. */
    readonly dataDir: string;
    /** The single account scope's profile segment. */
    readonly profile: string;
  }
  | {
    readonly ok: false;
    readonly code: "invalid_root" | "invalid_profile" | "escape";
    readonly message: string;
  };

/** A successful scope, after the caller has handled the refusal branch. */
export type ResolvedHarnessAuthScope = Extract<HarnessAuthScopeResult, { ok: true }>;

/** One safe filename segment: no separators, no traversal, no absolute paths. */
const SAFE_PROFILE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/**
 * Resolve the private auth dir for one thread root and profile. Pure: no
 * filesystem access, no credential, no secret value. The same inputs always
 * yield the same paths; distinct roots yield distinct paths.
 * @param root - the absolute thread root
 * @param profile - the admin-configured profile name (or `default`)
 * @returns the contained scope, or a typed refusal
 */
export function resolveHarnessAuthScope(
  root: string,
  profile: string,
): HarnessAuthScopeResult {
  if (!isAbsolute(root,)) {
    return { ok: false, code: "invalid_root", message: "an auth scope needs an absolute thread root", };
  }

  const name = profile.trim();
  if (!SAFE_PROFILE.test(name,)) {
    return {
      ok: false,
      code: "invalid_profile",
      message: "an auth scope needs a single safe profile name",
    };
  }

  const base = resolve(root,);
  const home = resolve(base, "auth", name,);
  const rel = relative(base, home,);
  if (rel === "" || rel.startsWith("..",) || isAbsolute(rel,)) {
    return { ok: false, code: "escape", message: "the auth dir escapes the thread root", };
  }

  return {
    ok: true,
    home,
    configDir: join(home, "config",),
    dataDir: join(home, "data",),
    profile: name,
  };
}

/**
 * The child env for a resolved scope: PATHS ONLY, never credential values.
 * Applied on top of the minimal child env at the final spawn merge, so it
 * replaces the inherited HOME instead of sharing the server's account.
 * @param scope - an accepted auth scope
 * @returns the HOME/XDG additions for the child process
 */
export function harnessAuthScopeEnv(scope: ResolvedHarnessAuthScope,): Record<string, string> {
  return {
    HOME: scope.home,
    XDG_CONFIG_HOME: scope.configDir,
    XDG_DATA_HOME: scope.dataDir,
  };
}
