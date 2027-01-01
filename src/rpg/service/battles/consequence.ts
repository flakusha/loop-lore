// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Failed-check consequence producer (immersion gate WI-3) for battle
 * outcomes: a failed die-backed battle check (missed attack roll, failed
 * social skill check) records an open consequence on
 * `immersion_failed_checks` so follow-up claims naming the action are
 * flagged by the gate until a narrative beat resolves them.
 *
 * Best-effort audit write, like the neighbouring D5-B wear settlement: the
 * battle already persisted, so a record failure is logged and swallowed
 * rather than failing the battle resolution.
 */
import type { Kysely, } from "kysely";

import type { DB, } from "../../../db/schema.js";
import { recordFailedCheck, } from "../../../immersion/index.js";
import { log, } from "../log.js";

/**
 * Record one open failed-check consequence for a battle outcome. Never
 * throws.
 * @param {Kysely<DB>} db
 * @param {string} chatId
 * @param {string} actorId
 * @param {string} blockedAction
 * @param {string} reason
 */
export async function recordBattleConsequence(
  db: Kysely<DB>,
  chatId: string,
  actorId: string,
  blockedAction: string,
  reason: string,
): Promise<void> {
  try {
    await recordFailedCheck(db, {
      chatId,
      actorId,
      blockedAction,
      reason,
      source: "battle",
    },);
  } catch (cause) {
    log().warn("Battle failed-check consequence skipped", {
      chatId,
      actorId,
      blockedAction,
      cause: cause instanceof Error ? cause.message : String(cause,),
    },);
  }
}
