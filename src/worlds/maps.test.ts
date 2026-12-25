// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/worlds/maps.test.ts — 2D/3D map data model (063).
 *
 * The point-resolve cases test EACH boundary edge on its own (x0, x1, y0,
 * y1) because an off-by-one in any one of them still passes a centre-point
 * test. The anchor cases prove the zone/location link survives a re-list,
 * which is the only way a caller reads it back.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MapType, ZoneType, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertLocations,
  insertMapZones,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import {
  anchorZoneToLocation,
  containsPoint,
  createMap,
  deleteZone,
  listMaps,
  listZones,
  MapError,
  resolveZoneAtPoint,
  upsertZone,
} from "./maps";
import type { Zone, } from "./maps-types";

let db: Kysely<DB>;

/** The rectangle every boundary case is measured against. */
const ZONE = { x: 10, y: 20, width: 5, height: 4, } as const;

/** Inclusive edges of ZONE: x0=10, x1=14, y0=20, y1=23. */
const EDGES = { x0: 10, x1: 14, y0: 20, y1: 23, } as const;

let mapId: string;

beforeEach(async () => {
  ({ db, } = await createTestDb());
  await insertUsers(db, "owner", "Owner", { id: "user-owner", },);
  await insertWorlds(db, "user-owner", "Test World", { id: "w1", },);
  const map = await createMap(db, "w1", { name: "Overworld", width: 100, height: 100, },);
  mapId = map.id;
},);

afterEach(async () => {
  await db.destroy();
},);

/** Create the shared rectangle on the current map at layer 0. */
async function seedZone() {
  return await upsertZone(db, { mapId, input: { name: "Vale", ...ZONE, zoneType: ZoneType.Region, }, },);
}

describe("createMap / listMaps", () => {
  test("defaults to a 2d surface", async () => {
    expect((await listMaps(db, "w1",))[0]?.map_type,).toBe(MapType.TwoD,);
  });

  test("creates a 3d surface", async () => {
    const map = await createMap(db, "w1", {
      name: "Dungeon",
      mapType: MapType.ThreeD,
      width: 20,
      height: 20,
    },);

    expect(map.map_type,).toBe(MapType.ThreeD,);
    expect((await listMaps(db, "w1",)).length,).toBe(2,);
  });

  test("rejects a degenerate extent", async () => {
    await expect(createMap(db, "w1", { name: "Bad", width: 0, height: 5, },),).rejects.toBeInstanceOf(
      MapError,
    );
  });

  test("lists only the requested world's maps", async () => {
    await insertWorlds(db, "user-owner", "Other World", { id: "w2", },);
    await createMap(db, "w2", { name: "Elsewhere", width: 5, height: 5, },);
    expect((await listMaps(db, "w1",)).length,).toBe(1,);
  });
});

describe("upsertZone / listZones", () => {
  test("creates a zone with metadata decoded", async () => {
    const zone = await upsertZone(db, {
      mapId,
      input: { name: "Keep", ...ZONE, metadata: { biome: "temperate", }, },
    },);

    expect(zone.zoneType,).toBe(ZoneType.Region,);
    expect(zone.z,).toBe(0,);
    expect(zone.metadata,).toEqual({ biome: "temperate", },);
    expect(zone.locationId,).toBeNull();

    const row = await db
      .selectFrom("map_zones",)
      .selectAll()
      .where("id", "=", zone.id,)
      .executeTakeFirstOrThrow();

    expect(row.map_id,).toBe(mapId,);
    expect(row.name,).toBe("Keep",);
    expect(row.zone_type,).toBe(ZoneType.Region,);
    expect(row.x,).toBe(ZONE.x,);
    expect(row.y,).toBe(ZONE.y,);
    expect(row.width,).toBe(ZONE.width,);
    expect(row.height,).toBe(ZONE.height,);
    expect(row.z,).toBe(0,);
    expect(row.location_id,).toBeNull();
    expect(JSON.parse(row.metadata,),).toEqual({ biome: "temperate", },);
  });

  test("replacing a zone rewrites its geometry in place", async () => {
    const zone = await seedZone();
    const updated = await upsertZone(
      db,
      { mapId, input: { name: "Vale", x: 0, y: 0, width: 2, height: 2, }, zoneId: zone.id, },
    );

    expect(updated.id,).toBe(zone.id,);
    expect(updated.width,).toBe(2,);
    expect((await listZones(db, { mapId, },)).length,).toBe(1,);
  });

  test("rejects a degenerate zone extent", async () => {
    await expect(
      upsertZone(db, { mapId, input: { name: "Bad", x: 0, y: 0, width: 0, height: 1, }, },),
    ).rejects.toBeInstanceOf(MapError,);
  });

  test("rejects an anchor location from another world", async () => {
    await insertWorlds(db, "user-owner", "Other World", { id: "w2", },);
    const foreign = await insertLocations(db, "w2", "Elsewhere",);

    await expect(
      upsertZone(db, {
        mapId,
        input: { name: "Foreign", ...ZONE, locationId: foreign, },
      },),
    ).rejects.toBeInstanceOf(MapError,);
  });

  test("rejects replacing an unknown zone", async () => {
    await expect(
      upsertZone(db, { mapId, input: { name: "Ghost", ...ZONE, }, zoneId: "nope", },),
    ).rejects.toBeInstanceOf(MapError,);
  });

  test("rejects a zone overlapping an existing one on the same layer", async () => {
    await seedZone();
    await expect(
      upsertZone(db, {
        mapId,
        input: { name: "Overlap", x: 12, y: 22, width: 5, height: 4, },
      },),
    ).rejects.toBeInstanceOf(MapError,);
  });

  test("rejects a duplicate rectangle on the same layer", async () => {
    await seedZone();
    await expect(
      upsertZone(db, { mapId, input: { name: "Twin", ...ZONE, }, },),
    ).rejects.toBeInstanceOf(MapError,);
  });

  test("allows edge-touching zones that share no tile", async () => {
    await seedZone();
    const neighbour = await upsertZone(db, {
      mapId,
      input: { name: "East", x: EDGES.x1 + 1, y: EDGES.y0, width: 5, height: 4, },
    },);

    expect(neighbour.id,).not.toBeUndefined();
    expect((await listZones(db, { mapId, },)).length,).toBe(2,);
  });

  test("allows the same rectangle on a different layer", async () => {
    await seedZone();
    const upper = await upsertZone(db, { mapId, input: { name: "Upper", ...ZONE, z: 1, }, },);
    expect(upper.z,).toBe(1,);
  });

  test("updating a zone does not conflict with itself", async () => {
    const zone = await seedZone();
    const updated = await upsertZone(db, {
      mapId,
      input: { name: "Vale", ...ZONE, },
      zoneId: zone.id,
    },);

    expect(updated.id,).toBe(zone.id,);
  });

  test("rejects an update that overlaps a sibling zone", async () => {
    const zone = await seedZone();
    await upsertZone(db, {
      mapId,
      input: { name: "East", x: EDGES.x1 + 1, y: EDGES.y0, width: 5, height: 4, },
    },);

    await expect(
      upsertZone(db, {
        mapId,
        input: { name: "Vale", x: EDGES.x1, y: EDGES.y0, width: 5, height: 4, },
        zoneId: zone.id,
      },),
    ).rejects.toBeInstanceOf(MapError,);
  });
});

describe("upsertZone — overlapping rectangles", () => {
  test("rejects a second zone overlapping the first on the same layer", async () => {
    await seedZone();

    await expect(
      upsertZone(db, { mapId, input: { name: "Clash", x: 12, y: 21, width: 5, height: 4, }, },),
    ).rejects.toBeInstanceOf(MapError,);
  });

  test("allows the same footprint on another layer", async () => {
    await seedZone();

    const upper = await upsertZone(db, {
      mapId,
      input: { name: "Upper", ...ZONE, z: 1, },
    },);

    expect(upper.z,).toBe(1,);
  });

  test("lets a zone keep its own rectangle", async () => {
    const zone = await seedZone();

    const same = await upsertZone(db, {
      mapId,
      input: { name: "Vale", ...ZONE, },
      zoneId: zone.id,
    },);

    expect(same.id,).toBe(zone.id,);
  });

  test("lets a zone shrink out of a legacy overlap", async () => {
    const zone = await seedZone();
    await insertMapZones(db, mapId, "Legacy", 12, 22, 5, 4,);

    const shrunk = await upsertZone(db, {
      mapId,
      input: { name: "Vale", x: 0, y: 0, width: 2, height: 2, },
      zoneId: zone.id,
    },);

    expect(shrunk.width,).toBe(2,);
  });

  test("rejects an update that still overlaps another zone", async () => {
    const zone = await seedZone();
    await insertMapZones(db, mapId, "Legacy", 12, 22, 5, 4,);

    await expect(
      upsertZone(db, {
        mapId,
        input: { name: "Vale", x: 12, y: 22, width: 5, height: 4, },
        zoneId: zone.id,
      },),
    ).rejects.toBeInstanceOf(MapError,);
  });
});

describe("zone world scoping and deletion", () => {
  async function seedOtherWorld() {
    await insertWorlds(db, "user-owner", "Other World", { id: "w2", },);
    const otherMap = await createMap(db, "w2", { name: "Elsewhere", width: 20, height: 20, },);
    const otherLoc = await insertLocations(db, "w2", "Outsider",);
    const otherZone = await upsertZone(db, {
      mapId: otherMap.id,
      input: { name: "Foreign Zone", x: 0, y: 0, width: 2, height: 2, locationId: otherLoc, },
    },);

    return { otherMap, otherLoc, otherZone, };
  }

  test("rejects updating a zone that belongs to another world's map", async () => {
    const { otherZone, } = await seedOtherWorld();

    await expect(
      upsertZone(db, {
        mapId,
        zoneId: otherZone.id,
        input: { name: "Hijack", x: 0, y: 0, width: 2, height: 2, },
      },),
    ).rejects.toBeInstanceOf(MapError,);

    expect((await listZones(db, { mapId: otherZone.mapId, },))[0]?.name,).toBe("Foreign Zone",);
  });

  test("rejects an upsert anchor located outside the map's world", async () => {
    const { otherLoc, } = await seedOtherWorld();

    await expect(
      upsertZone(db, {
        mapId,
        input: { name: "Bad", x: 0, y: 0, width: 2, height: 2, locationId: otherLoc, },
      },),
    ).rejects.toBeInstanceOf(MapError,);

    expect((await listZones(db, { mapId, },)).length,).toBe(0,);
  });

  test("accepts an upsert anchor inside the map's world", async () => {
    const locationId = await insertLocations(db, "w1", "Home",);
    const zone = await upsertZone(db, {
      mapId,
      input: { name: "Home", x: 0, y: 0, width: 2, height: 2, locationId, },
    },);

    expect(zone.locationId,).toBe(locationId,);
  });

  test("rejects a cross-world anchor without changing the existing link", async () => {
    const { otherLoc, } = await seedOtherWorld();
    const zone = await seedZone();

    await expect(
      anchorZoneToLocation(db, { zoneId: zone.id, locationId: otherLoc, },),
    ).rejects.toBeInstanceOf(MapError,);

    expect((await listZones(db, { mapId, },))[0]?.locationId,).toBeNull();
  });

  test("deleteZone removes only the addressed zone", async () => {
    const zone = await seedZone();
    const { otherZone, } = await seedOtherWorld();

    await deleteZone(db, zone.id,);
    expect((await listZones(db, { mapId, },)).length,).toBe(0,);
    expect((await listZones(db, { mapId: otherZone.mapId, },)).length,).toBe(1,);

    await expect(deleteZone(db, zone.id,),).rejects.toBeInstanceOf(MapError,);
  });
});

describe("anchorZoneToLocation", () => {
  test("the anchor survives re-listing the zones", async () => {
    const locationId = await insertLocations(db, "w1", "Vale Town", { coord_x: 12, coord_y: 21, },);
    const zone = await seedZone();

    const anchored = await anchorZoneToLocation(db, { zoneId: zone.id, locationId, },);
    expect(anchored.locationId,).toBe(locationId,);

    const listed = await listZones(db, { mapId, },);
    expect(listed.length,).toBe(1,);
    expect(listed[0]?.locationId,).toBe(locationId,);
  });

  test("an anchored location's own coordinates resolve back to its zone", async () => {
    const locationId = await insertLocations(db, "w1", "Vale Town", {
      coord_x: 12.5,
      coord_y: 22.25,
      coord_z: 0,
    },);

    const zone = await seedZone();
    await anchorZoneToLocation(db, { zoneId: zone.id, locationId, },);

    const hit = await resolveZoneAtPoint(db, { mapId, x: 12.5, y: 22.25, z: 0, },);
    expect(hit?.id,).toBe(zone.id,);
  });

  test("rejects anchoring to a location in another world", async () => {
    await insertWorlds(db, "user-owner", "Other World", { id: "w2", },);
    const foreign = await insertLocations(db, "w2", "Elsewhere",);
    const zone = await seedZone();

    await expect(
      anchorZoneToLocation(db, { zoneId: zone.id, locationId: foreign, },),
    ).rejects.toBeInstanceOf(MapError,);
  });

  test("rejects anchoring an unknown zone", async () => {
    await expect(
      anchorZoneToLocation(db, { zoneId: "nope", locationId: "loc-1", },),
    ).rejects.toBeInstanceOf(MapError,);
  });
});

describe("deleteZone", () => {
  test("removes a zone from the map's zone list", async () => {
    const zone = await seedZone();

    await deleteZone(db, zone.id,);

    expect(await listZones(db, { mapId, },),).toEqual([],);
  });

  test("rejects deleting an unknown zone", async () => {
    await expect(deleteZone(db, "nope",),).rejects.toBeInstanceOf(MapError,);
  });
});

describe("resolveZoneAtPoint — inclusive boundaries", () => {
  test("x0 (left edge) is inside", async () => {
    await seedZone();
    expect((await resolveZoneAtPoint(db, { mapId, x: EDGES.x0, y: 21, z: 0, },))?.x,).toBe(EDGES.x0,);
  });

  test("x1 (right edge) is inside", async () => {
    await seedZone();
    const hit = await resolveZoneAtPoint(db, { mapId, x: EDGES.x1, y: 21, z: 0, },);
    expect(hit?.x,).toBe(EDGES.x0,);
    expect(hit?.width,).toBe(5,);
  });

  test("y0 (top edge) is inside", async () => {
    await seedZone();
    expect((await resolveZoneAtPoint(db, { mapId, x: 12, y: EDGES.y0, z: 0, },))?.y,).toBe(EDGES.y0,);
  });

  test("y1 (bottom edge) is inside", async () => {
    await seedZone();
    const hit = await resolveZoneAtPoint(db, { mapId, x: 12, y: EDGES.y1, z: 0, },);
    expect(hit?.y,).toBe(EDGES.y0,);
    expect(hit?.height,).toBe(4,);
  });

  test("all four corners hit the same zone", async () => {
    const zone = await seedZone();
    const corners = [
      { x: EDGES.x0, y: EDGES.y0, z: 0, },
      { x: EDGES.x1, y: EDGES.y0, z: 0, },
      { x: EDGES.x0, y: EDGES.y1, z: 0, },
      { x: EDGES.x1, y: EDGES.y1, z: 0, },
    ];

    for (const corner of corners) {
      expect((await resolveZoneAtPoint(db, { mapId, ...corner, },))?.id,).toBe(zone.id,);
    }
  });

  test("one tile outside each edge misses", async () => {
    await seedZone();
    const outside = [
      { x: EDGES.x0 - 1, y: 21, z: 0, },
      { x: EDGES.x1 + 1, y: 21, z: 0, },
      { x: 12, y: EDGES.y0 - 1, z: 0, },
      { x: 12, y: EDGES.y1 + 1, z: 0, },
    ];

    for (const point of outside) {
      expect(await resolveZoneAtPoint(db, { mapId, ...point, },),).toBeNull();
    }
  });

  test("a different layer does not hit the zone", async () => {
    await seedZone();
    expect(await resolveZoneAtPoint(db, { mapId, x: 12, y: 21, z: 1, },),).toBeNull();
  });

  test("a mid-tile fractional point resolves to its zone", async () => {
    await seedZone();
    expect(await resolveZoneAtPoint(db, { mapId, x: 12.75, y: 22.5, z: 0, },),).not.toBeNull();
  });

  test("a 3d map resolves per layer", async () => {
    const tower = await createMap(db, "w1", { name: "Tower", mapType: MapType.ThreeD, width: 20, height: 20, },);
    await upsertZone(db, { mapId: tower.id, input: { name: "Ground", ...ZONE, z: 0, }, },);
    const upper = await upsertZone(db, {
      mapId: tower.id,
      input: { name: "Upper", x: 10, y: 20, width: 5, height: 4, z: 3, },
    },);

    expect((await resolveZoneAtPoint(db, { mapId: tower.id, x: 12, y: 21, z: 0, },))?.name,).toBe("Ground",);
    expect((await resolveZoneAtPoint(db, { mapId: tower.id, x: 12, y: 21, z: 3, },))?.id,).toBe(upper.id,);
    expect(await resolveZoneAtPoint(db, { mapId: tower.id, x: 12, y: 21, z: 1, },),).toBeNull();
  });

  test("pre-existing overlapping zones resolve by listing order, not insert order", async () => {
    // Seed overlapping rects directly: the guard cannot create them, but
    // legacy rows may exist. Insert the one that sorts LAST first.
    await db.insertInto("map_zones",).values({
      map_id: mapId,
      location_id: null,
      name: "sorts-last",
      x: 12,
      y: EDGES.y0 + 2,
      width: 5,
      height: 4,
    },).execute();

    const firstSorting = await db.insertInto("map_zones",).values({
      map_id: mapId,
      location_id: null,
      name: "sorts-first",
      ...ZONE,
    },).returningAll().executeTakeFirstOrThrow();

    // (13, 22) lies in both rects; listZones orders by z,y,x, so sorts-first wins.
    const hit = await resolveZoneAtPoint(db, { mapId, x: 13, y: 22, z: 0, },);
    expect(hit?.id,).toBe(firstSorting.id,);
  });
});

describe("upsertZone - same-layer overlap rejection", () => {
  test("rejects an insert overlapping an existing zone on the same layer", async () => {
    await seedZone();
    await expect(
      upsertZone(db, { mapId, input: { name: "Overlap", x: 12, y: 21, width: 4, height: 4, }, },),
    ).rejects.toBeInstanceOf(MapError,);
  });

  test("rejects a move that would overlap a sibling zone", async () => {
    const first = await seedZone();
    const second = await upsertZone(db, { mapId, input: { name: "East", x: 20, y: 20, width: 4, height: 4, }, },);
    await expect(
      upsertZone(db, { mapId, zoneId: second.id, input: { name: "East", x: 12, y: 21, width: 4, height: 4, }, },),
    ).rejects.toBeInstanceOf(MapError,);

    expect((await resolveZoneAtPoint(db, { mapId, x: 21, y: 21, z: 0, },))?.id,).toBe(second.id,);
    expect(first.id,).not.toBe(second.id,);
  });

  test("allows edge-touching zones, other layers, and self-updates", async () => {
    const zone = await seedZone();
    const neighbor = await upsertZone(db, { mapId, input: { name: "East", x: 15, y: 20, width: 4, height: 4, }, },);
    expect(neighbor.id,).toBeDefined();
    const above = await upsertZone(db, { mapId, input: { name: "Above", ...ZONE, z: 2, }, },);
    expect(above.id,).toBeDefined();
    const same = await upsertZone(db, {
      mapId,
      zoneId: zone.id,
      input: { name: "Vale", ...ZONE, zoneType: ZoneType.Region, },
    },);

    expect(same.id,).toBe(zone.id,);
    expect((await listZones(db, { mapId, },)).length,).toBe(3,);
  });

  test("points in disjoint zones resolve to their own zone regardless of write order", async () => {
    const east = await upsertZone(db, { mapId, input: { name: "East", x: 15, y: 20, width: 4, height: 4, }, },);
    const vale = await seedZone();
    expect((await resolveZoneAtPoint(db, { mapId, x: 12, y: 21, z: 0, },))?.id,).toBe(vale.id,);
    expect((await resolveZoneAtPoint(db, { mapId, x: 16, y: 21, z: 0, },))?.id,).toBe(east.id,);
  });
});

describe("containsPoint", () => {
  /** The rectangle every case is measured against: x0=10, x1=14, y0=20, y1=23. */
  const zone: Zone = {
    id: "zone-contains",
    mapId: "map-contains",
    locationId: null,
    name: "Vale",
    zoneType: ZoneType.Region,
    x: 10,
    y: 20,
    width: 5,
    height: 4,
    z: 0,
    metadata: {},
  };

  const at = (x: number, y: number, z = 0,) => ({ x, y, z, });

  test("a centre point is inside", () => {
    expect(containsPoint(zone, at(12, 21,),),).toBe(true,);
  });

  test("all four inclusive edges hit the zone", () => {
    expect(containsPoint(zone, at(10, 21,),),).toBe(true,);
    expect(containsPoint(zone, at(14, 21,),),).toBe(true,);
    expect(containsPoint(zone, at(12, 20,),),).toBe(true,);
    expect(containsPoint(zone, at(12, 23,),),).toBe(true,);
  });

  test("the corners are inside", () => {
    expect(containsPoint(zone, at(10, 20,),),).toBe(true,);
    expect(containsPoint(zone, at(14, 23,),),).toBe(true,);
  });

  test("one tile past any edge is outside", () => {
    expect(containsPoint(zone, at(9, 21,),),).toBe(false,);
    expect(containsPoint(zone, at(15, 21,),),).toBe(false,);
    expect(containsPoint(zone, at(12, 19,),),).toBe(false,);
    expect(containsPoint(zone, at(12, 24,),),).toBe(false,);
  });

  test("a point on another layer never hits the zone", () => {
    expect(containsPoint(zone, at(12, 21, 1,),),).toBe(false,);
  });

  test("fractional coordinates inside the rectangle hit it", () => {
    expect(containsPoint(zone, at(10.5, 21.25,),),).toBe(true,);
  });

  test("a 1x1 zone contains exactly its own tile", () => {
    const cell: Zone = { ...zone, width: 1, height: 1, };
    expect(containsPoint(cell, at(10, 20,),),).toBe(true,);
    expect(containsPoint(cell, at(11, 20,),),).toBe(false,);
    expect(containsPoint(cell, at(10, 21,),),).toBe(false,);
  });

  test("a degenerate zone (width 0) contains nothing", () => {
    const empty: Zone = { ...zone, width: 0, height: 0, };
    expect(containsPoint(empty, at(10, 20,),),).toBe(false,);
    expect(containsPoint(empty, at(9, 20,),),).toBe(false,);
  });
});
