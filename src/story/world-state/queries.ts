// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World State Service — Query & Snapshot Dispatchers
 *
 * State snapshots and read-only lookups for NPC/location state.
 */
import { uid, } from "../../utils";
import type { WorldState, } from "./types";

/**
 * Take a state snapshot for rollback/history
 * @param state
 * @param opts.worldId
 * @param opts.turnId
 * @param opts.messageId
 * @param opts.description
 * @returns {Promise<string>}
 */
export async function snapshot(
  state: WorldState,
  opts: {
    worldId: string;
    turnId?: string;
    messageId?: string;
    description?: string;
  },
): Promise<string> {
  const { worldId, turnId, messageId, description, } = opts;
  const id = uid();
  await state.db
    .insertInto("world_states",)
    .values({
      id,
      world_id: worldId,
      snapshot: "{}",
      trigger_message_id: messageId ?? null,
      trigger_turn_id: turnId ?? null,
      description: description ?? "Auto-snapshot",
    },)
    .execute();

  return id;
}

/**
 * Get NPC state for a given actor in a world
 * @param state
 * @param opts.actorId
 * @param opts.worldId
 */
export async function getNpcState(state: WorldState, opts: { actorId: string; worldId: string },) {
  const { actorId, worldId, } = opts;
  return state.db
    .selectFrom("npc_states",)
    .selectAll()
    .where("actor_id", "=", actorId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();
}

/**
 * List every NPC state row in a world, ordered by actor id.
 * @param state
 * @param worldId
 */
export async function listNpcStates(state: WorldState, worldId: string,) {
  return state.db
    .selectFrom("npc_states",)
    .selectAll()
    .where("world_id", "=", worldId,)
    .orderBy("actor_id", "asc",)
    .execute();
}

/**
 * Get location state for a given location
 * @param state
 * @param locationId
 * @returns {Promise<{ id: string; created_at: string; updated_at: string; world_id: string; weather: string | null; location_id: string; description_override: string | null; atmosphere: string | null; npcs_present: string; items_available: string; time_of_day: string | null; hazards: string; } | undefined>}
 */
export async function getLocationState(state: WorldState, locationId: string,) {
  return state.db
    .selectFrom("location_states",)
    .selectAll()
    .where("location_id", "=", locationId,)
    .executeTakeFirst();
}

/**
 * Get all NPCs at a given location
 * @param state
 * @param locationId
 * @returns {Promise<{ display_name: string; agent_type: AgentType; actor_id: string; health: number; mental_state: string; }[]>}
 */
export async function getNpcsAtLocation(state: WorldState, locationId: string,) {
  return state.db
    .selectFrom("npc_states",)
    .innerJoin("actors", "actors.id", "npc_states.actor_id",)
    .select([
      "npc_states.actor_id",
      "npc_states.health",
      "npc_states.mental_state",
      "actors.display_name",
      "actors.agent_type",
    ],)
    .where("npc_states.location_id", "=", locationId,)
    .execute();
}
