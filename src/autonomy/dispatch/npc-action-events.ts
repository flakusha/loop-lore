// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/autonomy/dispatch/npc-action-events.ts - auditable NPC action events
 *
 * Existing dispatch targets call {@link recordNpcActionEventsSafe} after
 * the work they already did, so the actions they produced land in
 * `npc_action_events` with the world/tick that produced them. Recording
 * is fire-and-forget: the safe wrapper never throws, so an event-write
 * failure can never abort or fail the tick (the scheduler already treats
 * a target skip as non-fatal; a recording outage must be quieter still).
 *
 * Retention: the newest {@link NPC_ACTION_EVENTS_RETENTION} rows per world
 * survive; older rows are pruned on insert.
 */
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import type { NpcActionKind, } from "../../db/enums-agency";
import type { DB, } from "../../db/schema";
import { uid, } from "../../utils";

/** Newest events kept per world; older rows are pruned on insert. */
export const NPC_ACTION_EVENTS_RETENTION = 500;

/** One action to record. `actorRef` is the acting NPC/party when the
 *  target knows it; `subjectRef` is what the action was about. */
export interface NpcActionEventInput {
  kind: NpcActionKind;
  actorRef?: string | null;
  subjectRef?: string | null;
  summary: string;
}

/** Where a batch of events belongs: one world tick. */
export interface NpcActionEventBatch {
  worldId: string;
  chatId?: string | null;
  tickIndex: number;
  nowMs: number;
  events: NpcActionEventInput[];
}

/**
 * Insert one tick's events and prune the world to the newest
 * {@link NPC_ACTION_EVENTS_RETENTION} rows.
 * @param db database handle
 * @param batch the tick context plus the actions it produced
 * @returns how many events were inserted (0 for an empty batch)
 */
export async function recordNpcActionEvents(
  db: Kysely<DB>,
  batch: NpcActionEventBatch,
): Promise<number> {
  if (batch.events.length === 0) { return 0; }

  await db
    .insertInto("npc_action_events",)
    .values(
      batch.events.map((event, index,) => ({
        id: uid(),
        world_id: batch.worldId,
        chat_id: batch.chatId ?? null,
        tick_index: batch.tickIndex,
        kind: event.kind,
        actor_ref: event.actorRef ?? null,
        subject_ref: event.subjectRef ?? null,
        summary: event.summary,
        // +index keeps intra-batch order stable under created_at ordering.
        created_at: batch.nowMs + index,
      })),
    )
    .execute();

  await sql`DELETE FROM npc_action_events
    WHERE world_id = ${batch.worldId}
      AND id NOT IN (
        SELECT id FROM npc_action_events
        WHERE world_id = ${batch.worldId}
        ORDER BY created_at DESC, tick_index DESC, id DESC
        LIMIT ${NPC_ACTION_EVENTS_RETENTION}
      )`.execute(db,);

  return batch.events.length;
}

/**
 * Fire-and-forget recording for dispatch targets: identical to
 * {@link recordNpcActionEvents} but a failed write reports 0 instead of
 * throwing, so recording can never abort the tick.
 * @param db database handle
 * @param batch the tick context plus the actions it produced
 * @returns how many events were inserted, or 0 when recording failed
 */
export async function recordNpcActionEventsSafe(
  db: Kysely<DB>,
  batch: NpcActionEventBatch,
): Promise<number> {
  try {
    return await recordNpcActionEvents(db, batch,);
  } catch {
    return 0;
  }
}
