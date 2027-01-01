// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Grid binding resolution — the anchored map wins, a world without a 2D map
 * binds nothing, and another world zone can never claim this chat grid.
 */
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MapType, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertLocations,
  insertMapZones,
  insertUsers,
  insertWorldMaps,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { createMap, } from "../worlds/maps";
import { resolveChatGridBinding, } from "./grid-binding";

let db: Kysely<DB>;

beforeEach(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, "owner", "Owner", { id: "user-owner", },);
  await insertWorlds(db, "user-owner", "Test World", { id: "w1", },);
  await insertWorlds(db, "user-owner", "Other World", { id: "w2", },);
  await insertLocations(db, "w1", "Vale", { id: "loc-a", },);
  await insertLocations(db, "w2", "Far Vale", { id: "loc-b", },);
},);

afterEach(async () => {
  await db.destroy();
},);

test("a zone anchored to the chat location names the map", async () => {
  const first = await createMap(db, "w1", { name: "Overworld", width: 20, height: 20, },);
  const second = await createMap(db, "w1", { name: "Vale", width: 20, height: 20, },);
  await insertMapZones(db, second.id, "Gate", 4, 2, 2, 2, { id: "z1", location_id: "loc-a", },);

  expect(await resolveChatGridBinding(db, { worldId: "w1", locationId: "loc-a", },),).toEqual({
    mapId: second.id,
    originX: 0,
    originY: 0,
    cellSize: 1,
  },);

  expect(first.id,).not.toBe(second.id,);
});

test("an unanchored chat falls back to the oldest 2D map", async () => {
  // Explicit created_at: same-second rows tie-break on id, not insertion order.
  const older = await insertWorldMaps(db, "w1", "Overworld", 20, 20, {
    id: "map-old",
    created_at: "2026-01-01T00:00:00Z",
  },);

  await insertWorldMaps(db, "w1", "Vale", 20, 20, {
    id: "map-new",
    created_at: "2026-02-01T00:00:00Z",
  },);

  expect(await resolveChatGridBinding(db, { worldId: "w1", locationId: "loc-a", },),).toEqual({
    mapId: older,
    originX: 0,
    originY: 0,
    cellSize: 1,
  },);

  expect(await resolveChatGridBinding(db, { worldId: "w1", locationId: null, },),).toEqual({
    mapId: older,
    originX: 0,
    originY: 0,
    cellSize: 1,
  },);
});

test("a world without a 2D map binds nothing", async () => {
  expect(await resolveChatGridBinding(db, { worldId: "w1", locationId: "loc-a", },),).toBeNull();

  await createMap(db, "w1", { name: "Dungeon", mapType: MapType.ThreeD, width: 20, height: 20, },);
  expect(await resolveChatGridBinding(db, { worldId: "w1", locationId: "loc-a", },),).toBeNull();
});

test("a zone anchored in another world never claims this grid", async () => {
  const mine = await createMap(db, "w1", { name: "Overworld", width: 20, height: 20, },);
  const theirs = await createMap(db, "w2", { name: "Far Overworld", width: 20, height: 20, },);
  await insertMapZones(db, theirs.id, "Far Gate", 1, 1, 2, 2, { id: "z2", location_id: "loc-b", },);

  expect(await resolveChatGridBinding(db, { worldId: "w1", locationId: "loc-b", },),).toEqual({
    mapId: mine.id,
    originX: 0,
    originY: 0,
    cellSize: 1,
  },);
});
