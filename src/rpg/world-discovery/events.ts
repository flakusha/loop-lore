// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/rpg/world-discovery/events.ts — append, read and prune the world event log
 *
 * Three functions touch `world_event_log`. This is the only module that
 * does, so the invariants the tick depends on live here and nowhere else:
 *
 *   1. EVERY event carries a `dedupeKey` and is inserted
 *      `ON CONFLICT (dedupe_key) DO NOTHING`. Idempotency is therefore a
 *      storage-layer property, not a convention a future writer has to
 *      remember: a replayed tick that re-derives the same event loses the
 *      insert and reports `false`. That is what makes "exactly once" hold
 *      across the crash-and-replay the scheduler performs
 *      (`src/autonomy/scheduler/README.md`, Persistence).
 *   2. The listing's ORDER BY is TOTAL (`tick_index DESC, id ASC`). Two
 *      events on one tick must never swap places between pages or between
 *      runs, and `id` is the only unique tie-break available.
 *   3. Pruning cuts on the persisted tick cursor, never on wall-clock
 *      time: a replayed tick still names its original tick in the key.
 */
import { getChildLogger, } from "../../logger";
import { recordWorldEvent, } from "../../observability/canvas-counters";
import { jsonStringifyOr, } from "../../utils";
import type { DiscoveryDb, WorldEventInput, WorldEventListQuery, WorldEventPage, } from "./types";

/**
 * 90 days at `autonomy.world-tick`'s 1 tick/min cadence — the same 90-day
 * window the seeded `log_retention_days` knob uses. Slower worlds retain
 * longer, never shorter; the current tick is always inside the window.
 */
export const WORLD_EVENT_RETENTION_TICKS = 129_600;

/** Hard ceiling on a page, so a caller cannot ask for the whole log. */
const MAX_PAGE_SIZE = 200;

/** Columns the listing returns. Kept in one place so row and select agree. */
const LISTED_COLUMNS = [
  "id",
  "world_id",
  "event_type",
  "subject_id",
  "actor_id",
  "payload",
  "tick_index",
  "created_at",
] as const;

/**
 * Append one event to the log.
 *
 * The insert is idempotent on `dedupeKey`, so callers MUST derive the key
 * from the tick and the subject rather than from anything that varies
 * between two runs of the same tick — a timestamp or a random id would
 * let a replay append a twin.
 *
 * @param db widened database handle
 * @param event the event to append, including its dedupe key
 * @returns true when the row was newly appended, false when the key was taken
 */
export async function emitWorldEvent(db: DiscoveryDb, event: WorldEventInput,): Promise<boolean> {
  const result = await db
    .insertInto("world_event_log",)
    .values({
      world_id: event.worldId,
      event_type: event.eventType,
      subject_id: event.subjectId,
      actor_id: event.actorId,
      tick_index: event.tick,
      payload: jsonStringifyOr(event.payload,),
      dedupe_key: event.dedupeKey,
    },)
    .onConflict((oc,) => oc.column("dedupe_key",).doNothing())
    .executeTakeFirst();

  // SQLite reports 0 affected rows when the conflict clause fires, so this
  // is the "did I actually write?" signal for a replayed tick. Only a real
  // append is counted and logged; a replayed key stays silent.
  const appended = Number(result?.numInsertedOrUpdatedRows ?? 0n,) === 1;
  if (appended) {
    recordWorldEvent(event.eventType,);
    getChildLogger("world-events",)?.info("world event appended", {
      worldId: event.worldId,
      event_type: event.eventType,
      subject_id: event.subjectId,
      count: 1,
    },);
  }

  return appended;
}

/**
 * Dedupe key for a discovery. Scoped to the LOCATION, not the tick: a
 * location is charted once for the life of the world, and two actors
 * crossing the threshold on the same tick must produce one event between
 * them.
 * @param worldId
 * @param locationId
 * @returns the dedupe key shared by every charting of this location
 */
export function discoveredKey(worldId: string, locationId: string,): string {
  return `discovered:${worldId}:${locationId}`;
}

/**
 * Dedupe key for a convoy. Scoped to the tick AND the party: a convoy is
 * legitimately in motion on many ticks, and each is its own event, but a
 * replay of the same tick is not.
 * @param worldId
 * @param tick
 * @param partyId
 * @returns the dedupe key for this party's convoy on this tick
 */
export function tradeRouteKey(worldId: string, tick: number, partyId: string,): string {
  return `trade-route:${worldId}:${tick}:${partyId}`;
}

/**
 * One page of the event log, newest tick first.
 *
 * Read-only: the admin panel is a viewer, and nothing in this file
 * mutates. `worldId` is required — the log is world-scoped and an
 * unfiltered read would scan every world in the database.
 * @param db
 * @param query
 * @returns one page of events, newest tick first, with the filtered total
 */
export async function listWorldEvents(db: DiscoveryDb, query: WorldEventListQuery,): Promise<WorldEventPage> {
  const pageSize = Math.min(Math.max(1, query.pageSize,), MAX_PAGE_SIZE,);
  const page = Math.max(1, query.page,);

  // Total order: tick_index is not unique, so `id` breaks ties.
  let rows = db.selectFrom("world_event_log",).select(LISTED_COLUMNS,).where("world_id", "=", query.worldId,);
  if (query.eventType) { rows = rows.where("event_type", "=", query.eventType,); }
  if (query.minTick !== undefined) { rows = rows.where("tick_index", ">=", query.minTick,); }

  // Sequential, not Promise.all: both are read-only counts, so overlap buys
  // nothing and Promise.all would leave the first rejection unobserved once
  // the other branch also fails. Awaiting in order means a failed count
  // throws to the caller instead of stranding the page query's rejection.
  const data = await rows
    .orderBy("tick_index", "desc",)
    .orderBy("id", "asc",)
    .limit(pageSize,)
    .offset((page - 1) * pageSize,)
    .execute();

  const counted = await rows.select((eb,) => eb.fn.countAll<string>().as("total",)).executeTakeFirst();

  return { data, total: Number(counted?.total ?? 0,), page, pageSize, };
}

/**
 * Delete events older than the retention window, measured in persisted
 * ticks — never in wall-clock time. A date cutoff could age out a tick
 * that a replay still writes to, because the dedupe key names the tick.
 *
 * One deterministic predicate: SQLite deletes the qualifying rows in a
 * single statement, so a failed statement leaves the whole boundary
 * untouched. ponytail: global cursor, one window; per-world cadences
 * need a per-world cursor before the window can be tuned per world.
 * @param db widened database handle
 * @param currentTick persisted `world_simulation_state.tick_count`
 * @returns number of rows deleted
 */
export async function pruneWorldEvents(db: DiscoveryDb, currentTick: number,): Promise<number> {
  const cutoff = Math.floor(currentTick,) - WORLD_EVENT_RETENTION_TICKS;
  const result = await db
    .deleteFrom("world_event_log",)
    .where("tick_index", "<", cutoff,)
    .executeTakeFirst();

  return Number(result.numDeletedRows ?? 0n,);
}
