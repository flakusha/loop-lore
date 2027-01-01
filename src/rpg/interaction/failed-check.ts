// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Failed-check consequence producer (immersion gate WI-3) for interaction
 * skill checks: a failed d20-vs-DC resolution records an open consequence on
 * `immersion_failed_checks` so follow-up claims naming the skill are flagged
 * by the gate until a narrative beat resolves them.
 *
 * Best-effort audit write, like the neighbouring skill-usage XP leg: the
 * interaction already persisted, so a record failure is logged and swallowed
 * rather than failing the resolution.
 */
import type { Kysely, } from "kysely";

import { InteractionOutcome, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { recordFailedCheck, } from "../../immersion";
import { getLogger, } from "../../logger";
import type { DiceRollResult, } from "../dice";
import type { ResolveInteractionParams, } from "./types";

/** Arguments for {@link recordFailedInteractionCheck}. */
export interface RecordFailedInteractionCheckArgs {
  readonly params: ResolveInteractionParams;
  readonly outcome: InteractionOutcome;
  readonly roll: DiceRollResult;
}

/**
 * Record a failed-check consequence for a failed interaction skill check.
 * Successful checks, blocked resolutions, and critical successes write
 * nothing. Never throws.
 * @param {Kysely<DB>} db
 * @param {RecordFailedInteractionCheckArgs} args
 */
export async function recordFailedInteractionCheck(
  db: Kysely<DB>,
  args: RecordFailedInteractionCheckArgs,
): Promise<void> {
  if (
    args.outcome !== InteractionOutcome.Failure &&
    args.outcome !== InteractionOutcome.CriticalFailure
  ) {
    return;
  }

  try {
    await recordFailedCheck(db, {
      chatId: args.params.chatId,
      actorId: args.params.actorId,
      blockedAction: args.params.skill,
      reason: `${args.params.skill} check failed: rolled ${args.roll.total} vs DC ${args.params.difficulty}`,
      source: "dice",
    },);
  } catch (cause) {
    getLogger().child({ module: "interaction", },).warn(
      `Failed-check consequence skipped for ${args.params.actorId} skill ${args.params.skill}:`,
      { error: cause instanceof Error ? cause.message : String(cause,), },
    );
  }
}
