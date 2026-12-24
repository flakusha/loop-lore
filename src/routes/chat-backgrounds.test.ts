/**
 * Tests for chat-backgrounds routes — catalog CRUD, per-chat assignment, and
 * the location→background auto-sync (unit + integration through the chats
 * location endpoint).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { AssetType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertAssets,
  insertChats,
  insertLocations,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { autoSyncChatBackground, chatBackgroundsRoutes, } from "./chat-backgrounds";
import { resolveChatBackground, setAssetAsChatBackground, } from "./chat-backgrounds/service";
import { ChatBackgroundUpdateBody, } from "./chat-backgrounds/shared";
import { chatsRoutes, } from "./chats";

/**
 * Insert a background row, setting generated columns directly (bypasses helper typing).
 * @param db
 * @param name
 * @param opts
 * @param opts.priority
 * @param opts.location_id
 * @param opts.world_id
 * @returns The created background row id.
 */
async function insertBg(
  db: Kysely<DB>,
  name: string,
  opts: { priority?: number; location_id?: string; world_id?: string },
): Promise<string> {
  const id = uid();
  await db
    .insertInto("chat_backgrounds",)
    .values({
      id,
      name,
      priority: opts.priority ?? 0,
      location_id: opts.location_id ?? null,
      world_id: opts.world_id ?? null,
    },)
    .execute();

  return id;
}

/**
 * Insert a location row with an explicit id (bypasses helper typing).
 * @param db
 * @param worldId
 * @param name
 * @param id
 */
async function insertLocationById(db: Kysely<DB>, worldId: string, name: string, id: string,): Promise<void> {
  await db
    .insertInto("locations",)
    .values({ id, world_id: worldId, name, },)
    .execute();
}

const USER_ROLE = "solo";

/**
 * @param db
 * @param userId
 */
function bgApp(db: Kysely<DB>, userId: string | null,): Elysia {
  return new Elysia({ name: "test-bg", },)
    .derive(() => ({ userId, userRole: USER_ROLE, }))
    .use(chatBackgroundsRoutes({ database: db, },),) as unknown as Elysia;
}

/**
 * @param db
 * @param userId
 */
function chatsApp(db: Kysely<DB>, userId: string | null,): Elysia {
  return new Elysia({ name: "test-bg-chats", },)
    .derive(() => ({ userId, userRole: USER_ROLE, }))
    .use(chatsRoutes({ database: db, config: {} as any, },),) as unknown as Elysia;
}

/**
 * @param db
 * @param userId
 */
async function insertUser(db: Kysely<DB>, userId: string,): Promise<void> {
  await db
    .insertInto("users",)
    .values({
      id: userId,
      username: `bg-user-${userId}`,
      display_name: "Bg User",
      role: "solo",
      status: "active",
      settings: "{}",
    },)
    .execute();

  await db
    .insertInto("actors",)
    .values({
      id: userId,
      actor_type: "user",
      display_name: "Bg User",
      user_id: userId,
      owner_id: userId,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },)
    .execute();
}

describe("chatBackgroundsRoutes", () => {
  let db: Kysely<DB>;
  let userId: string;
  let worldId: string;
  let chatId: string;
  let locId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();

    await insertUser(db, userId,);
    await insertWorlds(db, userId, "Bg World", {},);
    worldId = (await db.selectFrom("worlds",).select("id",).where("owner_id", "=", userId,).executeTakeFirst())!.id;
    await insertLocations(db, worldId, "Tavern", {},);
    locId = (await db.selectFrom("locations",).select("id",).where("world_id", "=", worldId,).executeTakeFirst())!.id;
    await insertChats(db, "Bg Chat", userId, { world_id: worldId, },);
    chatId = (await db.selectFrom("chats",).select("id",).where("created_by", "=", userId,).executeTakeFirst())!.id;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("background catalog CRUD", async () => {
    const app = bgApp(db, userId,);

    const empty = await app.handle(new Request("http://localhost/api/backgrounds",),);
    expect(empty.status,).toBe(200,);
    expect(((await empty.json()).data as unknown[]).length,).toBe(0,);

    const created = await app.handle(
      new Request("http://localhost/api/backgrounds", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Tavern Night", locationId: locId, worldId, priority: 5, },),
      },),
    );

    expect(created.status,).toBe(201,);
    const bgId = (await created.json()).id as string;

    const listed = await app.handle(new Request("http://localhost/api/backgrounds",),);
    const listBody = await listed.json();
    expect((listBody.data as { id: string; name: string; location_id: string | null; world_id: string | null }[])[0],)
      .toMatchObject({
        id: bgId,
        name: "Tavern Night",
        location_id: locId,
        world_id: worldId,
      },);
  });

  test("background catalog PATCH updates, clears scope, and 404s missing rows", async () => {
    const app = bgApp(db, userId,);

    const created = await app.handle(
      new Request("http://localhost/api/backgrounds", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Patchable", locationId: locId, worldId, priority: 2, },),
      },),
    );

    expect(created.status,).toBe(201,);
    const bgId = (await created.json()).id as string;

    const renamed = await app.handle(
      new Request(`http://localhost/api/backgrounds/${bgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "  Renamed  ", priority: 7, },),
      },),
    );

    expect(renamed.status,).toBe(200,);
    expect(
      (await renamed.json()).data as {
        id: string;
        name: string;
        priority: number;
        location_id: string | null;
        world_id: string | null;
      },
    )
      .toMatchObject({ id: bgId, name: "Renamed", priority: 7, location_id: locId, world_id: worldId, },);

    const cleared = await app.handle(
      new Request(`http://localhost/api/backgrounds/${bgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ worldId: null, locationId: null, },),
      },),
    );

    expect(cleared.status,).toBe(200,);
    expect((await cleared.json()).data as { world_id: string | null; location_id: string | null },)
      .toMatchObject({ world_id: null, location_id: null, },);

    const missing = await app.handle(
      new Request(`http://localhost/api/backgrounds/${uid()}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Ghost", },),
      },),
    );

    expect(missing.status,).toBe(404,);

    const blankName = await app.handle(
      new Request(`http://localhost/api/backgrounds/${bgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "   ", },),
      },),
    );

    expect(blankName.status,).toBe(400,);

    const emptyBody = await app.handle(
      new Request(`http://localhost/api/backgrounds/${bgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({},),
      },),
    );

    expect(emptyBody.status,).toBe(400,);
    const emptyJson = await emptyBody.json();
    expect(emptyJson.error,).toBe("no fields to update",);

    // The parse hook stashes the untouched raw body, so keys outside the
    // update allowlist are rejected with 400 naming the key (settings PATCH
    // key-allowlist convention) — even though the body schema mirror strips
    // them before the handler.
    const before = await db.selectFrom("chat_backgrounds",).selectAll()
      .where("id", "=", bgId,).executeTakeFirst();

    const unknownField = await app.handle(
      new Request(`http://localhost/api/backgrounds/${bgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ bogus: true, },),
      },),
    );

    expect(unknownField.status,).toBe(400,);
    const unknownBody = await unknownField.json();
    expect(unknownBody.error,).toBe("Unknown background keys are not allowed",);
    expect(unknownBody.details.rejectedKeys,).toEqual(["bogus",],);
    expect(
      await db.selectFrom("chat_backgrounds",).selectAll().where("id", "=", bgId,).executeTakeFirst(),
    ).toEqual(before,);

    // A valid field plus an unknown key is also 400, with the row unchanged.
    const mixed = await app.handle(
      new Request(`http://localhost/api/backgrounds/${bgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Renamed", sneaky: "x", },),
      },),
    );

    expect(mixed.status,).toBe(400,);
    const mixedBody = await mixed.json();
    expect(mixedBody.details.rejectedKeys,).toEqual(["sneaky",],);
    expect(
      await db.selectFrom("chat_backgrounds",).selectAll().where("id", "=", bgId,).executeTakeFirst(),
    ).toEqual(before,);
  });

  test("ChatBackgroundUpdateBody allows only the documented update keys", async () => {
    expect(Object.keys(ChatBackgroundUpdateBody.properties,),).toEqual([
      "name",
      "type",
      "locationId",
      "worldId",
      "assetId",
      "config",
      "priority",
    ],);

    expect(ChatBackgroundUpdateBody.additionalProperties,).toBe(false,);

    const schemaApp = new Elysia().post(
      "/update",
      ({ body, },) => body,
      { body: ChatBackgroundUpdateBody, },
    );

    const accepted = await schemaApp.handle(
      new Request("http://localhost/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Valid", worldId: null, priority: 3, },),
      },),
    );

    expect(accepted.status,).toBe(200,);

    expect(await accepted.json(),).toEqual({ name: "Valid", worldId: null, priority: 3, },);
  });

  test("set / get / remove background for a chat", async () => {
    const app = bgApp(db, userId,);
    await insertBg(db, "Forest", { priority: 1, location_id: locId, },);
    const bg =
      (await db.selectFrom("chat_backgrounds",).select("id",).where("name", "=", "Forest",).executeTakeFirst())!.id;

    // Initially none assigned.
    const noneRes = await app.handle(new Request(`http://localhost/api/chats/${chatId}/background`,),);
    expect((await noneRes.json()).data,).toBeNull();

    const bgAssignRes = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/background`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ backgroundId: bg, },),
      },),
    );

    expect(bgAssignRes.status,).toBe(200,);
    const assignBody = await bgAssignRes.json();
    expect(assignBody.data.id,).toBe(bg,);

    const bgCurrentRes = await app.handle(new Request(`http://localhost/api/chats/${chatId}/background`,),);
    expect((await bgCurrentRes.json()).data.id,).toBe(bg,);

    const delRes = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/background`, { method: "DELETE", },),
    );

    expect(delRes.status,).toBe(200,);
    const afterDel = await app.handle(new Request(`http://localhost/api/chats/${chatId}/background`,),);
    expect((await afterDel.json()).data,).toBeNull();
  });

  test("autoSyncChatBackground resolves highest-priority location match", async () => {
    const loc2 = uid();
    await insertLocationById(db, worldId, "Cave", loc2,);
    await insertBg(db, "Cave Glow", { priority: 1, location_id: loc2, },);
    await insertBg(db, "Cave Dark", { priority: 9, location_id: loc2, },);

    const resolved = await autoSyncChatBackground(db, chatId, loc2,);
    expect(resolved?.name,).toBe("Cave Glow",);

    const assignment = await db
      .selectFrom("chat_background_assignments",)
      .innerJoin("chat_backgrounds", "chat_backgrounds.id", "chat_background_assignments.background_id",)
      .select("chat_backgrounds.name",)
      .where("chat_background_assignments.chat_id", "=", chatId,)
      .executeTakeFirst();

    expect(assignment?.name,).toBe("Cave Glow",);
  });

  test("autoSync falls back when no location-scoped background matches", async () => {
    const farAway = uid();
    await insertLocationById(db, worldId, "Far Away", farAway,);
    const resolved = await autoSyncChatBackground(db, chatId, farAway,);
    expect(resolved,).not.toBeNull();
  });

  test("resolveChatBackground names location, world, and global tiers", async () => {
    const locA = uid();
    const locB = uid();
    await insertLocationById(db, worldId, "Tier A", locA,);
    await insertLocationById(db, worldId, "Tier B", locB,);
    await insertBg(db, "Tier A Glow", { priority: 1, location_id: locA, },);

    const direct = await resolveChatBackground(db, locA,);
    expect(direct?.resolved_from,).toBe("location",);
    expect(direct?.name,).toBe("Tier A Glow",);

    const viaWorld = await resolveChatBackground(db, locB,);
    expect(viaWorld?.resolved_from,).toBe("world",);

    await insertWorlds(db, userId, "Tierless World", {},);
    const otherWorldId =
      (await db.selectFrom("worlds",).select("id",).where("name", "=", "Tierless World",).executeTakeFirst())!.id;

    const lone = uid();
    await insertLocationById(db, otherWorldId, "Lone", lone,);
    await insertBg(db, "Everywhere", { priority: 1, },);

    const viaGlobal = await resolveChatBackground(db, lone,);
    expect(viaGlobal?.resolved_from,).toBe("global",);
    expect(viaGlobal?.name,).toBe("Everywhere",);
  });

  test("integration: PUT /api/chats/:id/location auto-syncs background", async () => {
    const app = chatsApp(db, userId,);

    const newLoc = uid();
    await insertLocationById(db, worldId, "Meadow", newLoc,);
    await insertBg(db, "Meadow Breeze", { priority: 2, location_id: newLoc, },);

    const locationRes = await app.handle(
      new Request(`http://localhost/api/chats/${chatId}/location`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ locationId: newLoc, },),
      },),
    );

    expect(locationRes.status,).toBe(200,);

    const chatRow = await db.selectFrom("chats",).select("current_location_id",).where("id", "=", chatId,)
      .executeTakeFirst();

    expect(chatRow?.current_location_id,).toBe(newLoc,);

    const bgRes = await bgApp(db, userId,).handle(new Request(`http://localhost/api/chats/${chatId}/background`,),);
    const bgBody = await bgRes.json();
    expect(bgBody.data?.name,).toBe("Meadow Breeze",);
  });

  test("setAssetAsChatBackground assigns a static catalog row and preserves ownership", async () => {
    const assetId = await insertAssets(
      db,
      userId,
      "generated.png",
      "image/png",
      AssetType.Image,
      10,
      "/tmp/generated.png",
    );

    const genChatId = uid();
    await insertChats(db, "BG Gen Chat", userId, { id: genChatId, world_id: worldId, },);

    const bgId = await setAssetAsChatBackground({
      database: db,
      chatId: genChatId,
      assetId,
    },);

    const bg = await db.selectFrom("chat_backgrounds",).selectAll().where("id", "=", bgId,)
      .executeTakeFirst();

    expect(bg,).toMatchObject({
      id: bgId,
      name: `Generated image ${assetId}`,
      type: "static",
      asset_id: assetId,
    },);

    const assignment = await db
      .selectFrom("chat_background_assignments",)
      .selectAll()
      .where("chat_id", "=", genChatId,)
      .executeTakeFirst();

    expect(assignment?.background_id,).toBe(bgId,);

    const asset = await db.selectFrom("assets",).select("owner_id",).where("id", "=", assetId,)
      .executeTakeFirst();

    expect(asset?.owner_id,).toBe(userId,);

    // Remove the global catalog row so fallback tests below start clean.
    await db.deleteFrom("chat_backgrounds",).where("id", "=", bgId,).execute();
  });

  test("GET resolves location-scoped fallback when the chat has no assignment", async () => {
    const app = bgApp(db, userId,);
    const fallbackLoc = await insertLocations(db, worldId, "Fallback Location", {},);
    const fallbackBgId = await insertBg(db, "Fallback Location BG", { priority: 3, location_id: fallbackLoc, },);
    const fallbackChat = uid();
    await insertChats(db, "Fallback Chat", userId, {
      id: fallbackChat,
      world_id: worldId,
      current_location_id: fallbackLoc,
    },);

    const res = await app.handle(new Request(`http://localhost/api/chats/${fallbackChat}/background`,),);
    const body = await res.json();
    expect(body.data,).toMatchObject({
      id: fallbackBgId,
      name: "Fallback Location BG",
      resolved_from: "location",
    },);
  });

  test("explicit chat assignment is preserved over location fallback", async () => {
    const app = bgApp(db, userId,);
    const fallbackLoc = await insertLocations(db, worldId, "Assigned Fallback Location", {},);
    await insertBg(db, "Assigned Fallback BG", { priority: 1, location_id: fallbackLoc, },);
    const manualBgId = await insertBg(db, "Manual Choice BG", { priority: 2, location_id: locId, },);
    const assignedChat = uid();
    await insertChats(db, "Assigned Chat", userId, {
      id: assignedChat,
      world_id: worldId,
      current_location_id: fallbackLoc,
    },);

    const assignRes = await app.handle(
      new Request(`http://localhost/api/chats/${assignedChat}/background`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ backgroundId: manualBgId, },),
      },),
    );

    expect(assignRes.status,).toBe(200,);

    const res = await app.handle(new Request(`http://localhost/api/chats/${assignedChat}/background`,),);
    const body = await res.json();
    expect(body.data,).toMatchObject({
      id: manualBgId,
      name: "Manual Choice BG",
      resolved_from: "world",
    },);
  });

  test("falls back to the global lowest-priority background", async () => {
    const app = bgApp(db, userId,);
    const globalHigh = await insertBg(db, "Global High Priority Value", { priority: 8, },);
    const globalLow = await insertBg(db, "Global Low Priority Value", { priority: 0, },);
    const globalWorld = await insertWorlds(db, userId, "Global Fallback World", {},);
    const noBgLoc = await insertLocations(db, globalWorld, "Global Fallback Location", {},);
    const globalChat = uid();
    await insertChats(db, "Global Chat", userId, {
      id: globalChat,
      world_id: globalWorld,
      current_location_id: noBgLoc,
    },);

    try {
      const res = await app.handle(new Request(`http://localhost/api/chats/${globalChat}/background`,),);
      const body = await res.json();
      expect(body.data,).toMatchObject({
        id: globalLow,
        name: "Global Low Priority Value",
        resolved_from: "global",
      },);

      // autoSync applies the global fallback to an unassigned chat.
      const syncChat = uid();
      await insertChats(db, "Global Sync Chat", userId, {
        id: syncChat,
        world_id: globalWorld,
        current_location_id: noBgLoc,
      },);

      const synced = await autoSyncChatBackground(db, syncChat, noBgLoc,);
      expect(synced?.id,).toBe(globalLow,);

      // autoSync overwrites the assignment with the global fallback.
      const manualBgId = await insertBg(db, "Global Manual BG", { priority: 1, location_id: locId, },);
      const preserveChat = uid();
      await insertChats(db, "Global Preserve Chat", userId, {
        id: preserveChat,
        world_id: globalWorld,
        current_location_id: noBgLoc,
      },);

      const assignRes = await app.handle(
        new Request(`http://localhost/api/chats/${preserveChat}/background`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ backgroundId: manualBgId, },),
        },),
      );

      expect(assignRes.status,).toBe(200,);
      expect((await autoSyncChatBackground(db, preserveChat, noBgLoc,))?.id,).toBe(globalLow,);
      const kept = await app.handle(new Request(`http://localhost/api/chats/${preserveChat}/background`,),);
      const keptBody = await kept.json();
      expect(keptBody.data,).toMatchObject({
        id: globalLow,
        resolved_from: "global",
      },);
    } finally {
      await db.deleteFrom("chat_backgrounds",).where("id", "in", [globalHigh, globalLow,],).execute();
    }
  });

  test("world-scoped default beats same-world location and global tiers", async () => {
    const app = bgApp(db, userId,);
    const tierWorld = await insertWorlds(db, userId, "World Tier World", {},);
    const worldLoc = await insertLocations(db, tierWorld, "World Tier Location", {},);
    const siblingLoc = await insertLocations(db, tierWorld, "World Tier Sibling", {},);
    const worldBg = await insertBg(db, "World Tier Default", { priority: 9, world_id: tierWorld, },);
    const siblingBg = await insertBg(db, "World Tier Sibling BG", { priority: 0, location_id: siblingLoc, },);
    const globalBg = await insertBg(db, "World Tier Global", { priority: 0, },);
    const tierChat = uid();
    await insertChats(db, "World Tier Chat", userId, {
      id: tierChat,
      world_id: tierWorld,
      current_location_id: worldLoc,
    },);

    try {
      const res = await app.handle(new Request(`http://localhost/api/chats/${tierChat}/background`,),);
      const body = await res.json();
      expect(body.data,).toMatchObject({
        id: worldBg,
        name: "World Tier Default",
        resolved_from: "world",
      },);

      const syncChat = uid();
      await insertChats(db, "World Tier Sync Chat", userId, {
        id: syncChat,
        world_id: tierWorld,
        current_location_id: worldLoc,
      },);

      expect((await autoSyncChatBackground(db, syncChat, worldLoc,))?.id,).toBe(worldBg,);
    } finally {
      await db.deleteFrom("chat_backgrounds",).where("id", "in", [worldBg, siblingBg, globalBg,],).execute();
    }
  });

  test("location-scoped background beats the world-scoped default", async () => {
    const app = bgApp(db, userId,);
    const tierWorld = await insertWorlds(db, userId, "Location Beats World", {},);
    const worldLoc = await insertLocations(db, tierWorld, "Location Beats World Loc", {},);
    const locBg = await insertBg(db, "Location Beats World BG", { priority: 9, location_id: worldLoc, },);
    const worldBg = await insertBg(db, "World Default Loses To Location", { priority: 1, world_id: tierWorld, },);
    const tierChat = uid();
    await insertChats(db, "Location Beats World Chat", userId, {
      id: tierChat,
      world_id: tierWorld,
      current_location_id: worldLoc,
    },);

    try {
      const res = await app.handle(new Request(`http://localhost/api/chats/${tierChat}/background`,),);
      const body = await res.json();
      expect(body.data,).toMatchObject({
        id: locBg,
        name: "Location Beats World BG",
        resolved_from: "location",
      },);
    } finally {
      await db.deleteFrom("chat_backgrounds",).where("id", "in", [locBg, worldBg,],).execute();
    }
  });

  test("world-less chat skips the world tier and falls through to global", async () => {
    const app = bgApp(db, userId,);
    const freshWorld = await insertWorlds(db, userId, "Worldless Fresh World", {},);
    const worldBg = await insertBg(db, "Worldless Skipped World BG", { priority: 0, world_id: worldId, },);
    const globalBg = await insertBg(db, "Worldless Global Fallback", { priority: 0, },);
    const worldlessLoc = await insertLocations(db, freshWorld, "Worldless Chat Location", {},);
    const worldlessChat = uid();
    await insertChats(db, "Worldless Chat", userId, {
      id: worldlessChat,
      world_id: null,
      current_location_id: worldlessLoc,
    },);

    try {
      const res = await app.handle(new Request(`http://localhost/api/chats/${worldlessChat}/background`,),);
      const body = await res.json();
      expect(body.data,).toMatchObject({
        id: globalBg,
        name: "Worldless Global Fallback",
        resolved_from: "global",
      },);
    } finally {
      await db.deleteFrom("chat_backgrounds",).where("id", "in", [worldBg, globalBg,],).execute();
    }
  });

  test("explicit assignment beats the world-scoped default", async () => {
    const app = bgApp(db, userId,);
    const assignedWorld = await insertWorlds(db, userId, "Assigned World", {},);
    const assignedLoc = await insertLocations(db, assignedWorld, "Assigned World Location", {},);
    const worldBg = await insertBg(db, "Assigned World Default", { priority: 0, world_id: assignedWorld, },);
    const manualBg = await insertBg(db, "Assigned World Manual", { priority: 5, world_id: assignedWorld, },);
    const assignedChat = uid();
    await insertChats(db, "Assigned World Chat", userId, {
      id: assignedChat,
      world_id: assignedWorld,
      current_location_id: assignedLoc,
    },);

    try {
      const assignRes = await app.handle(
        new Request(`http://localhost/api/chats/${assignedChat}/background`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ backgroundId: manualBg, },),
        },),
      );

      expect(assignRes.status,).toBe(200,);

      const res = await app.handle(new Request(`http://localhost/api/chats/${assignedChat}/background`,),);
      const body = await res.json();
      expect(body.data,).toMatchObject({
        id: manualBg,
        name: "Assigned World Manual",
        resolved_from: "world",
      },);

      // autoSync overwrites the assignment with the resolved world default.
      expect((await autoSyncChatBackground(db, assignedChat, assignedLoc,))?.id,).toBe(worldBg,);
    } finally {
      await db.deleteFrom("chat_backgrounds",).where("id", "in", [worldBg, manualBg,],).execute();
    }
  });
});
