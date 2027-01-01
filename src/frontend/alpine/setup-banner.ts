// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * First-run setup banner readiness, derived from the `/api/v1/setup/state`
 * payload (`{ checks: [{ id, ok, hint? }] }` — see
 * `src/routes/setup/routes.ts`). The payload has no top-level `ok`; setup is
 * complete only when there is at least one check and every check passes.
 * Malformed payloads are not ok (the banner shows); a failed fetch is
 * handled by the caller, which hides the banner on error.
 *
 * @param data - Parsed setup-state response body (unknown shape).
 * @returns True only when every reported check passed.
 */
export function setupStateOk(data: unknown,): boolean {
  if (typeof data !== "object" || data === null || !("checks" in data)) { return false; }
  const checks = data.checks;
  if (!Array.isArray(checks,) || checks.length === 0) { return false; }
  return checks.every((check,) => typeof check === "object" && check !== null && "ok" in check && check.ok === true);
}
