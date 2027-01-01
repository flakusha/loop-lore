// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Event Application — Event Handlers
 *
 * Per-event-type DB handlers, dispatched from applySingleEvent.
 */
import type { Kysely, } from "kysely";
import { WorldEventType, } from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import { getLogger, } from "../../../logger";
import { assertNever, safeJsonStringify, } from "../../../utils";
import { formatHuman, } from "../../../utils/date";
import type { ItemsService, } from "../../items";
import type { WorldEvent, } from "../../types";
import { promoteEventToLore, } from "../promote-lore";
import { applyItemTransfer, } from "./item-transfer";
import type { AppliedEvent, } from "./types";

/**
 * @param database
 * @param worldId
 * @param items
 * @param event
 * @returns {Promise<AppliedEvent>}
 */
export async function applySingleEvent(
  database: Kysely<DB>,
  worldId: string,
  items: ItemsService,
  event: WorldEvent,
): Promise<AppliedEvent> {
  switch (event.type) {
    case WorldEventType.LocationChange: {
      await applyLocationChange(database, event, worldId,);
      return { event, applied: true, };
    }

    case WorldEventType.NpcStateChange: {
      await applyNpcStateChange(database, event, worldId,);
      return { event, applied: true, };
    }

    case WorldEventType.TimeAdvancement: {
      await applyTimeAdvancement(database, worldId, event,);
      return { event, applied: true, };
    }

    case WorldEventType.LocationModification: {
      await applyLocationModification(database, event, worldId,);
      return { event, applied: true, };
    }

    case WorldEventType.WorldLoreUpdate: {
      await applyWorldLoreUpdate(database, worldId, event,);
      return { event, applied: true, };
    }

    case WorldEventType.CombatEvent: {
      await applyCombatEvent(database, event, worldId,);
      return { event, applied: true, };
    }

    case WorldEventType.ItemTransfer: {
      await applyItemTransfer(database, items, worldId, event,);
      return { event, applied: true, };
    }

    case WorldEventType.QuestProgress: {
      // Quest progress is handled by QuestEngine, not here
      return { event, applied: true, };
    }

    default: {
      return assertNever(event.type,);
    }
  }
}

/**
 * @param db
 * @param event
 * @param worldId
 * @returns {Promise<void>}
 */
export async function applyLocationChange(
  db: Kysely<DB>,
  event: WorldEvent,
  worldId?: string,
): Promise<void> {
  if (!event.locationId || !event.actorId) { return; }

  const location = await db
    .selectFrom("locations",)
    .select(["world_id",],)
    .where("id", "=", event.locationId,)
    .executeTakeFirst();

  if (!location || (worldId && location.world_id !== worldId)) {
    getLogger().child({ module: "event-apply", },).warn(
      "location_change: location is not in the event world; skipping",
      { worldId, actorId: event.actorId, locationId: event.locationId, locationWorldId: location?.world_id, },
    );

    return;
  }

  const scopeWorldId = worldId ?? location.world_id;
  const result = await db
    .updateTable("npc_states",)
    .set({ location_id: event.locationId, },)
    .where("actor_id", "=", event.actorId,)
    .where("world_id", "=", scopeWorldId,)
    .executeTakeFirst();

  if (worldId && Number(result?.numUpdatedRows ?? 0,) === 0) {
    getLogger().child({ module: "event-apply", },).warn(
      "location_change: actor is not in the event world; skipping",
      { worldId, actorId: event.actorId, locationId: event.locationId, },
    );
  }
}

/**
 * @param db
 * @param event
 * @param worldId
 * @returns {Promise<void>}
 */
export async function applyNpcStateChange(
  db: Kysely<DB>,
  event: WorldEvent,
  worldId?: string,
): Promise<void> {
  const npcActorId = (event.data.npcActorId ?? event.actorId) as string;
  if (!npcActorId) { return; }

  const changes = event.data.changes as Partial<Record<string, unknown>>;

  const update: Record<string, unknown> = {};
  if (changes.health != null) { update.health = changes.health; }
  if (changes.mental_state) { update.mental_state = changes.mental_state; }
  if (changes.relationships) {
    const r = safeJsonStringify(changes.relationships,);
    if (r.ok) { update.relationships = r.value; }
  }

  if (changes.knowledge) {
    const r = safeJsonStringify(changes.knowledge,);
    if (r.ok) { update.knowledge = r.value; }
  }

  if (Object.keys(update,).length > 0) {
    update.updated_at = new Date().toISOString();
    let query = db.updateTable("npc_states",).set(update,).where("actor_id", "=", npcActorId,);
    if (worldId) { query = query.where("world_id", "=", worldId,); }
    const result = await query.executeTakeFirst();
    if (worldId && Number(result?.numUpdatedRows ?? 0,) === 0) {
      getLogger().child({ module: "event-apply", },).warn(
        "npc_state_change: actor is not in the event world; skipping",
        { worldId, npcActorId, },
      );
    }
  }
}

/**
 * @param db
 * @param worldId
 * @param event
 * @returns {Promise<void>}
 */
export async function applyTimeAdvancement(db: Kysely<DB>, worldId: string, event: WorldEvent,): Promise<void> {
  const minutes = (event.data.minutesAdvanced ?? 60) as number;

  // Update time in all location states for this world
  const locationStates = await db
    .selectFrom("location_states",)
    .select(["id", "location_id", "time_of_day",],)
    .where("world_id", "=", worldId,)
    .execute();

  for (const state of locationStates) {
    const newTime = advanceTimeOfDay(state.time_of_day ?? "morning", minutes,);
    await db
      .updateTable("location_states",)
      .set({ time_of_day: newTime, },)
      .where("id", "=", state.id,)
      .execute();
  }
}

/**
 * @param current
 * @param minutes
 */
function advanceTimeOfDay(current: string, minutes: number,): string {
  const order = ["morning", "afternoon", "evening", "night",];
  const idx = order.indexOf(current,);
  if (idx === -1) { return "morning"; }
  const advanceSteps = Math.floor(minutes / 180,); // ~3 hours per step
  return order[(idx + advanceSteps) % order.length]!;
}

/**
 * @param db
 * @param event
 * @param worldId
 * @returns {Promise<void>}
 */
export async function applyLocationModification(
  db: Kysely<DB>,
  event: WorldEvent,
  worldId?: string,
): Promise<void> {
  const locationId = (event.data.locationId ?? event.locationId) as string;
  if (!locationId) { return; }

  const changes = event.data.changes as Partial<Record<string, unknown>>;
  const update: Record<string, unknown> = { updated_at: new Date().toISOString(), };

  if (changes.description_override) { update.description_override = changes.description_override; }
  if (changes.atmosphere) { update.atmosphere = changes.atmosphere; }
  if (changes.weather) { update.weather = changes.weather; }
  if (changes.hazards) {
    const r = safeJsonStringify(changes.hazards,);
    if (r.ok) { update.hazards = r.value; }
  }

  let query = db.updateTable("location_states",).set(update,).where("location_id", "=", locationId,);
  if (worldId) { query = query.where("world_id", "=", worldId,); }
  const result = await query.executeTakeFirst();
  if (worldId && Number(result?.numUpdatedRows ?? 0,) === 0) {
    getLogger().child({ module: "event-apply", },).warn(
      "location_modification: location is not in the event world; skipping",
      { worldId, locationId, },
    );
  }
}

/**
 * @param db
 * @param worldId
 * @param event
 * @returns {Promise<void>}
 */
export async function applyWorldLoreUpdate(db: Kysely<DB>, worldId: string, event: WorldEvent,): Promise<void> {
  const entry = event.data.newLoreEntry as string;
  if (!entry) { return; }

  // Append new lore to world's lore field
  const world = await db.selectFrom("worlds",).select("lore",).where("id", "=", worldId,).executeTakeFirst();

  if (world) {
    const existingLore = world.lore ?? "";
    const newLore = existingLore
      ? `${existingLore}\n\n### ${formatHuman(new Date(), { humanStyle: "date", },)}\n${entry}`
      : `### ${formatHuman(new Date(), { humanStyle: "date", },)}\n${entry}`;

    await db.updateTable("worlds",).set({ lore: newLore, },).where("id", "=", worldId,).execute();

    // Also promote to a structured, audience-scoped world_lore_entries row so the new
    // fact is injectable by loreSection (docs/spec/lore.md §4.1). Additive — the
    // `worlds.lore` text blob above is kept for display/backward-compat.
    if (event.data.promoteToLore !== false) {
      await promoteEventToLore(db, worldId, event,);
    }
  }
}

/**
 * @param db
 * @param event
 * @param worldId
 * @returns {Promise<void>}
 */
export async function applyCombatEvent(
  db: Kysely<DB>,
  event: WorldEvent,
  worldId?: string,
): Promise<void> {
  const defenderId = (event.data.defenderId ?? event.actorId) as string;
  const damage = (event.data.damage ?? 10) as number;
  const defeated = (event.data.defeated ?? false) as boolean;

  if (defenderId) {
    let selectQuery = db.selectFrom("npc_states",).select("health",).where("actor_id", "=", defenderId,);
    if (worldId) { selectQuery = selectQuery.where("world_id", "=", worldId,); }
    const npc = await selectQuery.executeTakeFirst();

    if (npc) {
      const newHealth = defeated ? 0 : Math.max(0, npc.health - damage,);
      let updateQuery = db
        .updateTable("npc_states",)
        .set({ health: newHealth, mental_state: newHealth <= 0 ? "defeated" : "hostile", },)
        .where("actor_id", "=", defenderId,);

      if (worldId) { updateQuery = updateQuery.where("world_id", "=", worldId,); }
      await updateQuery.execute();
    } else if (worldId) {
      getLogger().child({ module: "event-apply", },).warn(
        "combat_event: defender is not in the event world; skipping",
        { worldId, defenderId, },
      );
    }
  }
}

export { applyItemTransfer, } from "./item-transfer";
