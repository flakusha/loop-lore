// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for getLocationConnections.
 *
 * Real in-memory DB round-trips: unknown locations, stored adjacency,
 * deterministic order, empty/malformed graphs, and cross-world isolation.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema.js";
import { createTestDb, } from "../../../test-utils/create-test-db.js";
import {
  insertLocations,
  insertLocationStates,
  insertUsers,
  insertWorlds,
} from "../../../test-utils/insert-helpers.js";
import { uid, } from "../../../utils.js";
import { getLocationConnections, } from "./pathfinding.js";

let db: Kysely<DB>;

beforeAll(async () => {
  ({ db, } = await createTestDb());
},);

afterAll(async () => {
  await db.destroy();
},);

/** Create a world owned by a fresh user and return both ids. */
async function makeWorld(name: string,): Promise<{ ownerId: string; worldId: string }> {
  const ownerId = uid();
  const worldId = uid();
  await insertUsers(db, `owner-${ownerId}`, `Owner ${name}`, { id: ownerId, },);
  await insertWorlds(db, ownerId, name, { id: worldId, },);
  return { ownerId, worldId, };
}

/** Create a location plus its state row and return the location id. */
async function makeLocation(worldId: string, name: string,): Promise<string> {
  const locationId = uid();
  await insertLocations(db, worldId, name, { id: locationId, },);
  await insertLocationStates(db, locationId, worldId,);
  return locationId;
}

/** Persist the stored connections list for a location. */
async function connect(fromId: string, toIds: string[],): Promise<void> {
  await db.updateTable("locations",)
    .set({ connections: JSON.stringify(toIds,), },)
    .where("id", "=", fromId,)
    .execute();
}

describe("getLocationConnections", () => {
  test("returns empty for an unknown location", async () => {
    expect(await getLocationConnections(db, uid(),),).toEqual([],);
  });

  test("returns exactly the stored connections, excluding an unconnected same-world location", async () => {
    const { worldId, } = await makeWorld("Ordered Realm",);
    for (const id of ["loc-c", "loc-b", "loc-a", "loc-z",]) {
      await insertLocations(db, worldId, `Room ${id}`, { id, },);
      await insertLocationStates(db, id, worldId,);
    }

    // Stored out of order: the seeded wander/flee rng indexes into the
    // deterministic read, not the order the writer happened to supply.
    await connect("loc-c", ["loc-b", "loc-a",],);

    expect(await getLocationConnections(db, "loc-c",),).toEqual(["loc-a", "loc-b",],);
  });

  test("returns every stored connection (no five-location cap)", async () => {
    const { worldId, } = await makeWorld("Crowded Realm",);
    const ids = ["hub", "n0", "n1", "n2", "n3", "n4", "n5",];
    for (const id of ids) {
      await insertLocations(db, worldId, `Room ${id}`, { id, },);
      await insertLocationStates(db, id, worldId,);
    }

    await connect("hub", ids.slice(1,).reverse(),);

    expect(await getLocationConnections(db, "hub",),).toEqual(ids.slice(1,),);
  });

  test("degrades to no neighbors for an empty or malformed graph", async () => {
    const { worldId, } = await makeWorld("Lonely Realm",);
    const solo = await makeLocation(worldId, "Solo",);
    await makeLocation(worldId, "Neighbor",);
    expect(await getLocationConnections(db, solo,),).toEqual([],);

    await connect(solo, [],);
    expect(await getLocationConnections(db, solo,),).toEqual([],);

    await db.updateTable("locations",).set({ connections: "{not json", },)
      .where("id", "=", solo,).execute();

    expect(await getLocationConnections(db, solo,),).toEqual([],);
  });

  test("isolates worlds: a stored cross-world id is not a neighbor", async () => {
    const first = await makeWorld("First World",);
    const second = await makeWorld("Second World",);
    const home = await makeLocation(first.worldId, "Home",);
    const neighbor = await makeLocation(first.worldId, "Neighbor",);
    const farAway = await makeLocation(second.worldId, "Far Away",);

    await connect(home, [neighbor, farAway,],);
    expect(await getLocationConnections(db, home,),).toEqual([neighbor,],);
  });
});
