// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Location delete teardown: every no-cascade FK to locations.id (child
 * locations, actor_locations, npc_states, world_items, quests.time_location_id,
 * interaction_logs, travel_route_stops, chats.current_location_id) must be
 * released inside the transaction or SQLite aborts with a FOREIGN KEY error and
 * the location survives. Also verifies 404 on absent/foreign locations and
 * world isolation.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { InteractionCategory, ItemCategory, QuestType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertItems,
  insertLocations,
  insertLocationStates,
  insertNpcStates,
  insertQuests,
  insertTravelRouteStops,
  insertUsers,
  insertWorldItems,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { handleDeleteLocation, } from "./locations-delete";

let db: Kysely<DB>;
let ownerId: string;

beforeAll(async () => {
  ({ db, } = await createTestDb());
  ownerId = await insertUsers(db, `ld-${crypto.randomUUID()}`, "LD",);
},);

afterAll(async () => {
  await db.destroy();
},);

interface Seeded {
  worldId: string;
  parent: string;
  child: string;
  actorId: string;
  chatId: string;
  routeId: string;
  questId: string;
  stateId: string;
}

/** World with a parent + child location and a row in every referencing table. */
async function seedWorld(): Promise<Seeded> {
  const worldId = await insertWorlds(db, ownerId, `LD World ${uid()}`,);
  const parent = await insertLocations(db, worldId, "Keep",);
  const child = await insertLocations(db, worldId, "Courtyard", { parent_location_id: parent, },);
  const actorId = await insertActors(db, `LD Actor ${uid()}`, { user_id: ownerId, owner_id: ownerId, },);

  const stateId = await insertLocationStates(db, parent, worldId,);
  const routeId = uid();
  await db.insertInto("travel_routes",).values({
    id: routeId,
    world_id: worldId,
    name: "Road",
    kind: "road",
  },).execute();

  await insertTravelRouteStops(db, routeId, parent, 0,);
  await db.insertInto("actor_locations",).values({
    actor_id: actorId,
    physical_location_id: parent,
    spatial_location_id: parent,
  },).execute();

  const itemId = await insertItems(db, worldId, "Sword", ItemCategory.Weapon,);
  await insertWorldItems(db, worldId, itemId, { location_id: parent, },);
  await insertNpcStates(db, actorId, worldId, { location_id: parent, },);
  const questId = await insertQuests(db, worldId, actorId, "Find the key", QuestType.Time, 1, {
    time_location_id: parent,
  },);

  const chatId = await insertChats(db, "LD Chat", ownerId, { world_id: worldId, current_location_id: parent, },);
  await db.insertInto("interaction_logs",).values({
    id: uid(),
    chat_id: chatId,
    world_id: worldId,
    actor_id: actorId,
    location_id: parent,
    command: "study",
    category: InteractionCategory.Intellect,
    skill: "intellect",
    difficulty: 0,
    outcome: "success",
  },).execute();

  return { worldId, parent, child, actorId, chatId, routeId, questId, stateId, };
}

describe("handleDeleteLocation teardown", () => {
  test("deleting a referenced parent location succeeds and cleans per policy", async () => {
    const s = await seedWorld();

    const res = await handleDeleteLocation(db, s.worldId, s.parent, ownerId, "admin",);
    expect(res.status,).toBe(204,);

    const loc = await db.selectFrom("locations",).select("id",).where("id", "=", s.parent,).executeTakeFirst();
    expect(loc,).toBeUndefined();

    const child = await db.selectFrom("locations",).select("parent_location_id",).where("id", "=", s.child,)
      .executeTakeFirst();

    expect(child,).toEqual({ parent_location_id: null, },);

    const states = await db.selectFrom("location_states",).select("id",).where("id", "=", s.stateId,).execute();
    expect(states,).toHaveLength(0,);

    const stops = await db.selectFrom("travel_route_stops",).select("id",).where("location_id", "=", s.parent,)
      .execute();

    expect(stops,).toHaveLength(0,);

    const positions = await db.selectFrom("actor_locations",).select("actor_id",).where("actor_id", "=", s.actorId,)
      .execute();

    expect(positions,).toHaveLength(0,);

    const chat = await db.selectFrom("chats",).select("current_location_id",).where("id", "=", s.chatId,)
      .executeTakeFirst();

    expect(chat,).toEqual({ current_location_id: null, },);

    const npc = await db.selectFrom("npc_states",).select("location_id",).where("actor_id", "=", s.actorId,)
      .executeTakeFirst();

    expect(npc,).toEqual({ location_id: null, },);

    const worldItems = await db.selectFrom("world_items",).select("location_id",).where("world_id", "=", s.worldId,)
      .execute();

    expect(worldItems.map((r,) => r.location_id),).toEqual([null,],);

    const quest = await db.selectFrom("quests",).select("time_location_id",).where("id", "=", s.questId,)
      .executeTakeFirst();

    expect(quest,).toEqual({ time_location_id: null, },);

    const logs = await db.selectFrom("interaction_logs",).select("location_id",).where("chat_id", "=", s.chatId,)
      .execute();

    expect(logs,).toHaveLength(1,);
    expect(logs[0]?.location_id,).toBeNull();
  });

  test("deleting a location in world A leaves world B untouched", async () => {
    const worldA = await seedWorld();
    const worldB = await seedWorld();

    const res = await handleDeleteLocation(db, worldA.worldId, worldA.parent, ownerId, "admin",);
    expect(res.status,).toBe(204,);

    const bLoc = await db.selectFrom("locations",).select("id",).where("id", "=", worldB.parent,).executeTakeFirst();
    expect(bLoc,).toEqual({ id: worldB.parent, },);

    const bStates = await db.selectFrom("location_states",).select("id",).where("id", "=", worldB.stateId,).execute();
    expect(bStates,).toHaveLength(1,);

    const bPositions = await db.selectFrom("actor_locations",).select("actor_id",).where(
      "actor_id",
      "=",
      worldB.actorId,
    ).execute();

    expect(bPositions,).toHaveLength(1,);

    const bNpc = await db.selectFrom("npc_states",).select("location_id",).where("actor_id", "=", worldB.actorId,)
      .executeTakeFirst();

    expect(bNpc,).toEqual({ location_id: worldB.parent, },);

    const bItems = await db.selectFrom("world_items",).select("location_id",).where("world_id", "=", worldB.worldId,)
      .execute();

    expect(bItems.map((r,) => r.location_id),).toEqual([worldB.parent,],);

    const bQuest = await db.selectFrom("quests",).select("time_location_id",).where("id", "=", worldB.questId,)
      .executeTakeFirst();

    expect(bQuest,).toEqual({ time_location_id: worldB.parent, },);

    const bLogs = await db.selectFrom("interaction_logs",).select("location_id",).where("chat_id", "=", worldB.chatId,)
      .execute();

    expect(bLogs,).toHaveLength(1,);
    expect(bLogs[0]?.location_id,).toBe(worldB.parent,);

    const bStops = await db.selectFrom("travel_route_stops",).select("id",).where("location_id", "=", worldB.parent,)
      .execute();

    expect(bStops,).toHaveLength(1,);

    const bChat = await db.selectFrom("chats",).select("current_location_id",).where("id", "=", worldB.chatId,)
      .executeTakeFirst();

    expect(bChat,).toEqual({ current_location_id: worldB.parent, },);
  });

  test("unknown or foreign-world location returns 404 and changes nothing", async () => {
    const worldA = await seedWorld();
    const worldB = await seedWorld();

    const unknown = await handleDeleteLocation(db, worldA.worldId, uid(), ownerId, "admin",);
    expect(unknown.status,).toBe(404,);

    const foreign = await handleDeleteLocation(db, worldA.worldId, worldB.parent, ownerId, "admin",);
    expect(foreign.status,).toBe(404,);

    const stillThere = await db
      .selectFrom("locations",)
      .select("id",)
      .where("id", "in", [worldA.parent, worldB.parent,],)
      .execute();

    expect(stillThere.map((r,) => r.id).sort(),).toEqual([worldA.parent, worldB.parent,].sort(),);

    const state = await db.selectFrom("location_states",).select("id",).where("id", "=", worldA.stateId,).execute();
    expect(state,).toHaveLength(1,);
  });

  test("non-owner is denied and the location survives", async () => {
    const s = await seedWorld();
    const otherId = await insertUsers(db, `ld-other-${crypto.randomUUID()}`, "LDO",);

    const res = await handleDeleteLocation(db, s.worldId, s.parent, otherId, "user",);
    expect(res.status,).toBe(403,);

    const loc = await db.selectFrom("locations",).select("id",).where("id", "=", s.parent,).executeTakeFirst();
    expect(loc,).toEqual({ id: s.parent, },);
  });
});
