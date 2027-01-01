// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/run-mode.ts — explicit application run-mode signal

/** Env var carrying the explicit application run mode. Only `dev` unlocks solo auth. */
export const RUN_MODE_ENV_VAR = "LOOP_LORE_RUN_MODE";

/** Run-mode value set by the `bun dev` script. */
export const DEV_RUN_MODE = "dev";

/**
 * True when the process was launched in dev run mode (the `bun dev` script sets
 * {@link RUN_MODE_ENV_VAR}). Dev mode is the only run mode where the passwordless
 * solo/demo user is allowed, and only with the auth environment unset.
 * @param env - environment to inspect (defaults to process.env)
 * @returns boolean
 */
export function isDevRunMode(env: Record<string, string | undefined> = process.env,): boolean {
  return env[RUN_MODE_ENV_VAR] === DEV_RUN_MODE;
}

/**
 * Default for `auth.required` when no operator config/env source sets it.
 * Dev run mode (solo/demo) stays passwordless (`false`); every other run mode
 * is the multi-user production case and requires auth (`true`). Explicit config
 * file or `AUTH_REQUIRED` env values still win because this feeds the base
 * defaults before the config layers merge.
 * @param env - environment to inspect (defaults to process.env)
 * @returns false in dev run mode, true otherwise
 */
export function defaultAuthRequired(env: Record<string, string | undefined> = process.env,): boolean {
  return !isDevRunMode(env,);
}
