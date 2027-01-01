// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Radius lookup over live actor positions with the joinable-chat gates. */

import { afterEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { ChatVisibility, } from "../../db/enums";
import { WorldVisibility, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActorLocations,
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { joinableRoutes, } from "./joinable";

interface NearbyBody {
  data: Array<{
    actorId: string;
    locationId: string;
    distance: number;
    chats: Array<{ chatId: string; chatName: string }>;
  }>;
  pagination: { total: number; page: number; pageSize: number };
}

let fixture: TestDb | null = null;

function createApp(db: Kysely<DB>, userId: string,) {
  return new Elysia({ name: "test-nearby-joinable", },)
    .derive(() => ({ userId, userRole: "user", }))
    .use(joinableRoutes({ database: db, config: {} as never, },),) as unknown as Elysia;
}

async function newDb(): Promise<Kysely<DB>> {
  fixture = await createTestDb();
  return fixture.db;
}

afterEach(async () => {
  if (fixture) {
    await fixture.db.destroy();
    fixture = null;
  }
},);

async function seedActor(
  db: Kysely<DB>,
  actorId: string,
  worldId: string,
  coords: [number, number, number,] | null,
): Promise<string> {
  await insertActors(db, `Actor ${actorId}`, { id: actorId, actor_type: "character", },);
  const locationId = uid();
  await insertLocations(db, worldId, `Loc ${actorId}`, {
    id: locationId,
    coord_x: coords?.[0] ?? null,
    coord_y: coords?.[1] ?? null,
    coord_z: coords?.[2] ?? null,
  },);

  await insertActorLocations(db, locationId, locationId, { actor_id: actorId, },);
  return locationId;
}

async function seedChat(
  db: Kysely<DB>,
  name: string,
  ownerId: string,
  worldId: string,
  actorId: string,
  locationId: string,
  visibility: ChatVisibility = ChatVisibility.Public,
): Promise<string> {
  const chatId = uid();
  await insertChats(db, name, ownerId, {
    id: chatId,
    world_id: worldId,
    current_location_id: locationId,
    visibility,
  },);

  await insertChatParticipants(db, chatId, actorId,);
  return chatId;
}

describe("nearby joinable actors", () => {
  test("returns nearby actors ordered by distance with their public joinable chats", async () => {
    const db = await newDb();
    const userId = uid();
    const ownerId = uid();
    await insertUsers(db, `u-${userId}`, "User", { id: userId, },);
    await insertUsers(db, `u-${ownerId}`, "Owner", { id: ownerId, },);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Public World", {
      id: worldId,
      visibility: WorldVisibility.Public,
    },);

    const anchorId = await seedActor(db, userId, worldId, [0, 0, 0,],);
    const nearId = uid();
    const nearLoc = await seedActor(db, nearId, worldId, [2, 0, 0,],);
    const midId = uid();
    const midLoc = await seedActor(db, midId, worldId, [5, 0, 0,],);
    const farId = uid();
    const farLoc = await seedActor(db, farId, worldId, [50, 0, 0,],);

    const nearChat = await seedChat(db, "Near", ownerId, worldId, nearId, nearLoc,);
    const midChat = await seedChat(db, "Mid", ownerId, worldId, midId, midLoc,);
    await seedChat(db, "Far", ownerId, worldId, farId, farLoc,);
    await seedChat(db, "Secret", ownerId, worldId, nearId, nearLoc, ChatVisibility.Private,);
    const joinedChat = await seedChat(db, "Joined", ownerId, worldId, nearId, nearLoc,);
    await insertChatParticipants(db, joinedChat, userId,);

    const res = await createApp(db, userId,).handle(
      new Request(`http://localhost/api/chats/joinable/nearby?location=${anchorId}&radius=10`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as NearbyBody;
    expect(body.data.map((row,) => row.actorId),).toEqual([nearId, midId,],);
    expect(body.data[0]!.distance,).toBe(2,);
    expect(body.data[0]!.chats.map((chat,) => chat.chatId),).toEqual([nearChat,],);
    expect(body.data[1]!.chats.map((chat,) => chat.chatId),).toEqual([midChat,],);
    expect(body.pagination.total,).toBe(2,);

    // Total counts every matched actor (pre-slice), not the returned page.
    const paged = await createApp(db, userId,).handle(
      new Request(`http://localhost/api/chats/joinable/nearby?location=${anchorId}&radius=10&limit=1`,),
    );

    const pagedBody = (await paged.json()) as NearbyBody;
    expect(pagedBody.data,).toHaveLength(1,);
    expect(pagedBody.pagination.total,).toBe(2,);
  });

  test("returns nothing from a world the caller cannot access", async () => {
    const db = await newDb();
    const userId = uid();
    const ownerId = uid();
    await insertUsers(db, `u-${userId}`, "User", { id: userId, },);
    await insertUsers(db, `u-${ownerId}`, "Owner", { id: ownerId, },);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Private World", {
      id: worldId,
      visibility: WorldVisibility.Private,
    },);

    const anchorId = await seedActor(db, userId, worldId, [0, 0, 0,],);
    const nearbyId = uid();
    const nearbyLoc = await seedActor(db, nearbyId, worldId, [1, 0, 0,],);
    await seedChat(db, "Hidden", ownerId, worldId, nearbyId, nearbyLoc,);

    const res = await createApp(db, userId,).handle(
      new Request(`http://localhost/api/chats/joinable/nearby?location=${anchorId}&radius=10`,),
    );

    expect(res.status,).toBe(200,);
    expect(((await res.json()) as NearbyBody).data,).toEqual([],);
  });

  test("falls back to the anchor location when its coordinates are missing", async () => {
    const db = await newDb();
    const userId = uid();
    const ownerId = uid();
    await insertUsers(db, `u-${userId}`, "User", { id: userId, },);
    await insertUsers(db, `u-${ownerId}`, "Owner", { id: ownerId, },);
    const worldId = uid();
    await insertWorlds(db, ownerId, "Public World", {
      id: worldId,
      visibility: WorldVisibility.Public,
    },);

    await insertActors(db, "User Actor", { id: userId, actor_type: "user", },);
    const anchorId = uid();
    await insertLocations(db, worldId, "Unplaced Anchor", { id: anchorId, },);
    const nearbyId = uid();
    const nearbyLoc = await seedActor(db, nearbyId, worldId, [1, 0, 0,],);
    const sameLocId = uid();
    await insertActors(db, "Same Actor", { id: sameLocId, actor_type: "character", },);
    await insertActorLocations(db, anchorId, anchorId, { actor_id: sameLocId, },);
    await seedChat(db, "Same", ownerId, worldId, sameLocId, anchorId,);
    await seedChat(db, "Elsewhere", ownerId, worldId, nearbyId, nearbyLoc,);

    const res = await createApp(db, userId,).handle(
      new Request(`http://localhost/api/chats/joinable/nearby?location=${anchorId}&radius=10`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as NearbyBody;
    expect(body.data.map((row,) => row.actorId),).toEqual([sameLocId,],);
  });
});
