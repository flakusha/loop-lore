// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pre-send age-consent hint for the TUI.
 *
 * `enforceAgeGate` (src/routes/messages/guards.ts) is a global per-user gate,
 * not a chat flag, so the hint reads the same per-user status the web guard
 * uses: GET /api/v1/age-gate/status → { isEnabled, hasPassed, ... }. The
 * server stays authoritative; any failure fails open (null) so a broken status
 * call never blocks a send the server would accept.
 */
import { resolveApiBase, } from "../../utils/api-base";
import { API_BASE, fetchJson, } from "./api";

/** Shape of GET /api/v1/age-gate/status the hint reads. */
export interface AgeGateStatus {
  isEnabled: boolean;
  hasPassed: boolean;
  minimumAge?: number;
  mode?: string;
}

/** Verbatim copy of `ageGate.intro` (en.json); the TUI renders plain English. */
export const AGE_GATE_CONSENT_LINE = "To use this service, you must confirm you are old enough.";

/** Successful statuses keyed by session token; failures are never cached. */
const cache = new Map<string, AgeGateStatus>();

/** Clear the module cache (tests only). */
export function resetAgeGateCache(): void {
  cache.clear();
}

/**
 * Fetch (or reuse) the per-user age-gate status for `sessionToken`.
 * @param sessionToken - bearer token; omit to query anonymously
 * @returns the status, or null when the gate state is unknown (fail open)
 */
export async function getAgeGateStatus(sessionToken?: string,): Promise<AgeGateStatus | null> {
  const key = sessionToken ?? "";
  const cached = cache.get(key,);
  if (cached) { return cached; }

  try {
    const result = await fetchJson<AgeGateStatus>(
      `${resolveApiBase(API_BASE,)}/api/v1/age-gate/status`,
      {
        auth: sessionToken ? { sessionToken, } : undefined,
        handle401: false,
      },
    );

    if (!result.ok) { return null; }
    const status = result.data;
    if (
      !status || typeof status.isEnabled !== "boolean" || typeof status.hasPassed !== "boolean"
    ) {
      return null;
    }

    cache.set(key, status,);
    return status;
  } catch {
    return null;
  }
}
