// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the CanvasScene read-model route — projection contents, both
 * access gates (chat + bound map world), signed tile URL presence/absence,
 * and the always-empty P0 objects layer.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import { AssetType, } from "../db/enums";
import { WorldVisibility, } from "../db/enums-story";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertAssets,
  insertChats,
  insertGameStates,
  insertLocations,
  insertMapZones,
  insertUsers,
  insertWorldMaps,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { canvasSceneRoutes, } from "./canvas-scene";

const config = {
  assets: { signedUrlSecret: "canvas-scene-test-secret", signedUrlExpirySeconds: 900, },
  auth: { jwtSecret: "canvas-scene-test-jwt", },
} as unknown as Config;

interface CanvasSceneBody {
  schemaVersion: number;
  chatId: string;
  binding: { mapId: string; originX: number; originY: number; cellSize: number } | null;
  map: {
    id: string;
    name: string;
    width: number;
    height: number;
    tileAssetId: string | null;
    tileUrl: string | null;
  } | null;
  zones: { id: string; name: string; mapId: string; locationId: string | null }[];
  state: { grid: { width: number; height: number }; entities: unknown[] } | null;
  analysis: { movements: { entityId: string }[] } | null;
  objects: unknown[];
}

function createApp(db: Kysely<DB>, userId: string | null,): Elysia {
  return new Elysia({ name: "test-canvas-scene", },)
    .derive(() => ({ userId, userRole: "user", }))
    .use(canvasSceneRoutes({ database: db, config, }, "/api",),) as unknown as Elysia;
}

describe("canvasSceneRoutes", () => {
  let db: Kysely<DB>;
  const ownerId = crypto.randomUUID();
  const strangerId = crypto.randomUUID();
  const worldId = "cs-world";
  const tileAssetId = "cs-tile-asset";
  const mapId = "cs-map";
  const zoneId = "cs-zone";
  const noTileWorldId = "cs-no-tile-world";
  const noTileMapId = "cs-no-tile-map";
  let boundChatId: string;
  let noTileChatId: string;
  let noMapChatId: string;
  let foreignChatId: string;
  let privateWorldChatId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    const testDb = await createTestDb();
    db = testDb.db;

    await insertUsers(db, "cs-owner", "Canvas Owner", { id: ownerId, },);
    await insertUsers(db, "cs-stranger", "Canvas Stranger", { id: strangerId, },);
    await insertWorlds(db, ownerId, "Canvas World", { id: worldId, visibility: WorldVisibility.Private, },);
    await insertLocations(db, worldId, "Gate Room", { id: "cs-loc-a", },);

    await insertAssets(db, ownerId, "tile.png", "image/png", AssetType.Image, 128, "cs/tile.png", {
      id: tileAssetId,
    },);

    await insertWorldMaps(db, worldId, "Overworld", 12, 10, {
      id: mapId,
      tile_asset_id: tileAssetId,
    },);

    await insertMapZones(db, mapId, "Gate", 2, 3, 2, 2, {
      id: zoneId,
      location_id: "cs-loc-a",
    },);

    boundChatId = await insertChats(db, "cs-bound-chat", ownerId, {
      world_id: worldId,
      current_location_id: "cs-loc-a",
    },);

    await insertGameStates(db, boundChatId, {
      state: JSON.stringify({
        grid: { width: 12, height: 10, },
        entities: [{ id: "hero", name: "Hero", kind: "pc", x: 1, y: 1, },],
      },),
      location_id: "cs-loc-a",
    },);

    await insertGameStates(db, boundChatId, {
      state: JSON.stringify({
        grid: { width: 12, height: 10, },
        entities: [{ id: "hero", name: "Hero", kind: "pc", x: 2, y: 2, },],
      },),
      location_id: "cs-loc-a",
    },);

    await insertWorlds(db, ownerId, "No Tile World", { id: noTileWorldId, visibility: WorldVisibility.Private, },);
    await insertWorldMaps(db, noTileWorldId, "Blank Map", 8, 8, { id: noTileMapId, },);
    noTileChatId = await insertChats(db, "cs-no-tile-chat", ownerId, { world_id: noTileWorldId, },);

    noMapChatId = await insertChats(db, "cs-no-map-chat", ownerId,);
    await insertGameStates(db, noMapChatId, {
      state: JSON.stringify({
        grid: { width: 6, height: 6, },
        entities: [{ id: "hero", name: "Hero", kind: "pc", x: 1, y: 1, },],
      },),
    },);

    foreignChatId = await insertChats(db, "cs-foreign-chat", strangerId,);

    const privateWorldId = "cs-private-world";
    await insertWorlds(db, strangerId, "Stranger World", {
      id: privateWorldId,
      visibility: WorldVisibility.Private,
    },);

    await insertWorldMaps(db, privateWorldId, "Stranger Map", 4, 4, { id: "cs-private-map", },);
    privateWorldChatId = await insertChats(db, "cs-private-world-chat", ownerId, {
      world_id: privateWorldId,
    },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  it("returns 401 without userId", async () => {
    const app = createApp(db, null,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${boundChatId}/canvas-scene`,),);
    expect(res.status,).toBe(401,);
  });

  it("returns the CanvasScene projection with map, zones, state and signed tile URL", async () => {
    const app = createApp(db, ownerId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${boundChatId}/canvas-scene`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as CanvasSceneBody;

    expect(body.schemaVersion,).toBe(1,);
    expect(body.chatId,).toBe(boundChatId,);
    expect(body.binding,).toEqual({ mapId, originX: 0, originY: 0, cellSize: 1, },);
    expect(body.map?.id,).toBe(mapId,);
    expect(body.map?.name,).toBe("Overworld",);
    expect(body.map?.width,).toBe(12,);
    expect(body.map?.height,).toBe(10,);
    expect(body.map?.tileAssetId,).toBe(tileAssetId,);
    expect(body.map?.tileUrl,).toContain(`/api/v1/assets/${tileAssetId}/raw?expires=`,);
    expect(body.map?.tileUrl,).toContain("&sig=",);
    expect(body.zones,).toHaveLength(1,);
    expect(body.zones[0]?.id,).toBe(zoneId,);
    expect(body.zones[0]?.mapId,).toBe(mapId,);
    expect(body.zones[0]?.locationId,).toBe("cs-loc-a",);
    expect(body.state?.entities,).toHaveLength(1,);
    expect(body.analysis?.movements,).toHaveLength(1,);
    expect(body.objects,).toEqual([],);
  });

  it("returns a bare scene (null binding/map, empty zones) for a chat without a map", async () => {
    const app = createApp(db, ownerId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${noMapChatId}/canvas-scene`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as CanvasSceneBody;

    expect(body.binding,).toBeNull();
    expect(body.map,).toBeNull();
    expect(body.zones,).toEqual([],);
    expect(body.state,).not.toBeNull();
    expect(body.analysis,).not.toBeNull();
    expect(body.objects,).toEqual([],);
  });

  it("returns null state/analysis and no tile URL when a bound map has no tile asset", async () => {
    const app = createApp(db, ownerId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${noTileChatId}/canvas-scene`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as CanvasSceneBody;

    expect(body.binding?.mapId,).toBe(noTileMapId,);
    expect(body.map?.tileAssetId,).toBeNull();
    expect(body.map?.tileUrl,).toBeNull();
    expect(body.state,).toBeNull();
    expect(body.analysis,).toBeNull();
    expect(body.zones,).toEqual([],);
    expect(body.objects,).toEqual([],);
  });

  it("returns 404 for a foreign chat id", async () => {
    const app = createApp(db, ownerId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${foreignChatId}/canvas-scene`,),);
    expect(res.status,).toBe(404,);
  });

  it("returns 404 for an unknown chat id", async () => {
    const app = createApp(db, ownerId,);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${crypto.randomUUID()}/canvas-scene`,),
    );

    expect(res.status,).toBe(404,);
  });

  it("returns 404 when the bound map's world is not accessible", async () => {
    const app = createApp(db, ownerId,);
    const res = await app.handle(new Request(`http://localhost/api/chats/${privateWorldChatId}/canvas-scene`,),);
    expect(res.status,).toBe(404,);
  });
});
