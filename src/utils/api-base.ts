// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * API-base resolver shared by the CLI and TUI HTTP surfaces.
 * Kept out of the CLI layer so the TUI bundle never pulls it in.
 */
import { getEffectiveServerBind, } from "../config/state-dir";

const FALLBACK_API_BASE = "http://localhost:3000";

/**
 * One normalization for every base URL: trim and drop trailing slashes.
 * @param base - raw base URL
 * @returns the canonical base (empty when the input was blank)
 */
function normalizeBase(base: string,): string {
  return base.trim().replace(/\/+$/, "",);
}

/**
 * Resolve the API base at call time, not at import time.
 *
 * Precedence: `LOOP_LORE_API_BASE_URL` > `configuredBase` > `defaultBase`.
 * `defaultBase` is each caller's import-time constant, so existing test
 * seams that build expected URLs from it keep working when env is unchanged.
 *
 * @param defaultBase - caller's no-config default (env-at-import or localhost).
 * @param configuredBase - per-call/config override; blank values are ignored.
 * @returns the effective API base URL.
 */
export function resolveApiBase(defaultBase: string = FALLBACK_API_BASE, configuredBase?: string,): string {
  const fromEnv = normalizeBase(process.env.LOOP_LORE_API_BASE_URL ?? "",);
  if (fromEnv) { return fromEnv; }

  const configured = normalizeBase(configuredBase ?? "",);
  return configured ? configured : defaultBase;
}

/**
 * One lazy API base for every CLI/TUI client. Importing this module must not
 * freeze config or DATA_DIR: callers apply --instance/--feature first.
 */

/**
 * Resolve the base URL clients should use right now.
 * Explicit env wins; otherwise follow the effective config bind, PORT, then
 * the shipped default port. Always a loopback URL so autostart can match it.
 * @returns the API base without a trailing slash
 */
export function getApiBase(): string {
  const explicit = normalizeBase(process.env.LOOP_LORE_API_BASE_URL ?? "",);
  if (explicit) { return explicit; }

  const port = getEffectiveServerBind()?.port ?? process.env.PORT ?? 3000;
  return `http://localhost:${port}`;
}
