// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Global generation hold (kill-switch for NEW generations).
 *
 * Read fresh from `system_config` (`generation_paused`) on every check —
 * same rationale as the autonomy kill-switch: an operator flip takes
 * effect between requests with no restart. Missing key reads as unheld.
 *
 * Read failures fail CLOSED (held) with a logged warning: this is a kill
 * switch, so when the hold state cannot be proven the safe answer is to
 * refuse new starts. One bounded retry absorbs a transient SQLite busy
 * error (the connection busy timeout already waits inside each query);
 * only two consecutive failures stop generation, and the warning names
 * the cause so an operator can see why.
 *
 * Engaged: `validateGenerateRequest` refuses new generations (user-visible
 * 409), auto-gen schedulers skip before any provider call. In-flight
 * generations run to completion — hold refuses to START, never tears down.
 */
import type { Kysely, } from "kysely";
import { getConfig, getConfigValue, setConfig, } from "../admin/config";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";

/** `system_config` key holding the global generation hold. `"true"` = held. */
export const GENERATION_PAUSED_KEY = "generation_paused";

/** Hold-read attempts before failing closed (one retry for transient busy). */
const HOLD_READ_ATTEMPTS = 2;

/**
 * Whether the global generation hold is engaged right now.
 * @param db
 * @returns true when `generation_paused` is `"true"`
 */
export async function isGenerationHeld(db: Kysely<DB>,): Promise<boolean> {
  for (let attempt = 1; attempt <= HOLD_READ_ATTEMPTS; attempt++) {
    try {
      return (await getConfigValue(db, GENERATION_PAUSED_KEY,)) === "true";
    } catch (error) {
      if (attempt === HOLD_READ_ATTEMPTS) {
        warnHoldReadFailed(error,);
        return true;
      }
    }
  }

  return true;
}

/** Fail-closed warning; logging never changes the verdict. */
function warnHoldReadFailed(error: unknown,): void {
  try {
    getLogger().warn("generation hold unreadable; failing closed", {
      event: "generation.hold_read_failed",
      attempts: HOLD_READ_ATTEMPTS,
      error: error instanceof Error ? error.message : String(error,),
    },);
  } catch {
    // Logging is best-effort; the fail-closed verdict must not depend on it.
  }
}

/** Current operator hold state for admin/status surfaces. */
export interface GenerationHoldState {
  paused: boolean;
  key: typeof GENERATION_PAUSED_KEY;
  updatedAt: string | null;
}

/**
 * Read the global generation hold state for status/control surfaces.
 * Display surface: stays fail-open on read error (shows unpaused) so the
 * admin card still renders when the DB is unhealthy; enforcement is
 * `isGenerationHeld`, which fails closed.
 * @param db
 * @returns hold state
 */
export async function getGenerationHoldState(db: Kysely<DB>,): Promise<GenerationHoldState> {
  try {
    const row = await getConfig(db, GENERATION_PAUSED_KEY,);
    return { paused: row?.value === "true", key: GENERATION_PAUSED_KEY, updatedAt: row?.updated_at ?? null, };
  } catch {
    return { paused: false, key: GENERATION_PAUSED_KEY, updatedAt: null, };
  }
}

/**
 * Set the global generation hold. Paused = refuse NEW generation starts.
 * In-flight work is unaffected.
 * @param db
 * @param paused
 * @param reason
 */
export async function setGenerationHeld(db: Kysely<DB>, paused: boolean, reason?: string,): Promise<void> {
  await setConfig(
    db,
    GENERATION_PAUSED_KEY,
    paused ? "true" : "false",
    reason ?? "Operator generation pause toggle",
  );
}
