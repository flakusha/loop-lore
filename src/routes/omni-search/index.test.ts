// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssets,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { omniSearchRoutes, } from "./index";

const BASE = "http://localhost";

let db: Kysely<DB>;
let sqlite: Database;
let userId: string;
let chatId: string;
let otherChatId: string;

function app(user: string | null,): Elysia {
  return new Elysia({ name: "test-omni-search", },)
    .derive(() => ({ userId: user, userRole: "user", }))
    .use(omniSearchRoutes({ database: db, },),) as unknown as Elysia;
}

function get(route: Elysia, path: string,) {
  const handle = (route as unknown as { handle: (r: Request,) => Promise<Response> }).handle;
  return handle(new Request(`${BASE}${path}`,),);
}

interface OmniBody {
  query: string;
  chats: { chatId: string; chatName: string }[];
  messages: { messageId: string; chatId: string; snippet: string }[];
  assets: { assetId: string; filename: string; matchScore: number }[];
  characters: { characterId: string; name: string; avatarAssetId: string | null }[];
  notices?: { code: string; field?: string; surface?: string }[];
}

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, sqlite, } = await createTestDb());
  userId = uid();
  await insertUsers(db, `u-${userId}`, "Test User", { id: userId, } as never,);
  await insertActors(db, "Test User Actor", {
    id: userId,
    actor_type: "user",
    user_id: userId,
    owner_id: userId,
  } as never,);

  chatId = uid();
  await insertChats(db, "Tavern Tales", userId, { id: chatId, mode: "story", } as never,);
  await insertChatParticipants(db, chatId, userId, {},);
  await insertActors(db, "Barkeep", { id: uid(), actor_type: "character", } as never,);

  await insertMessages(db, chatId, userId, "user", "a round of tavern ale", {
    id: uid(),
    content_plaintext: "a round of tavern ale",
  },);

  otherChatId = uid();
  await insertChats(db, "Tavern Annex", userId, { id: otherChatId, mode: "story", } as never,);
  await insertChatParticipants(db, otherChatId, userId, {},);
  await insertMessages(db, otherChatId, userId, "user", "another round of tavern ale", {
    id: uid(),
    content_plaintext: "another round of tavern ale",
  },);

  await insertAssets(db, userId, "Tavern interior.png", "image/png", AssetType.Image, 1024, "/t.png", {
    visibility: "private",
  } as never,);
},);

afterAll(async () => {
  await db.destroy();
  sqlite.close();
},);

describe("omniSearchRoutes — GET /api/search", () => {
  test("fans one query out to chats + messages + assets", async () => {
    const res = await get(app(userId,), "/api/search?q=tavern",);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.query,).toBe("tavern",);
    expect(body.chats.map((c,) => c.chatId),).toContain(chatId,);
    expect(body.messages.length,).toBeGreaterThan(0,);
    expect(body.assets.map((a,) => a.filename),).toContain("Tavern interior.png",);
    expect("notices" in body,).toBe(false,);
  });

  test("returns characters matching the query (FE-034)", async () => {
    const res = await get(app(userId,), "/api/search?q=barkeep",);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.characters.map((c,) => c.name),).toContain("Barkeep",);
  });

  test("401 when no userId is derived", async () => {
    const res = await get(app(null,), "/api/search?q=tavern",);
    expect(res.status,).toBe(401,);
  });

  test("stranger sees none of the owner's surfaces", async () => {
    const stranger = uid();
    await insertUsers(db, `u-${stranger}`, "Stranger", { id: stranger, } as never,);
    const res = await get(app(stranger,), "/api/search?q=tavern",);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.chats,).toEqual([],);
    expect(body.messages,).toEqual([],);
    expect(body.assets.map((a,) => a.filename),).not.toContain("Tavern interior.png",);
  });

  test("chatId scopes message hits to one chat", async () => {
    const res = await get(app(userId,), `/api/search?q=tavern&chatId=${otherChatId}`,);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.messages.length,).toBeGreaterThan(0,);
    expect(body.messages.every((m,) => m.chatId === otherChatId),).toBe(true,);
  });

  test("fractional limit is floored instead of 500ing", async () => {
    const res = await get(app(userId,), "/api/search?q=tavern&limit=2.5",);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.messages.length,).toBeLessThanOrEqual(2,);
  });

  test("plain query text without DSL stays notice-free", async () => {
    const res = await get(app(userId,), `/api/search?q=${encodeURIComponent("12:30",)}`,);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect("notices" in body,).toBe(false,);
  });

  test("DSL in: restricts fan-out and free terms skip clauses", async () => {
    const res = await get(app(userId,), `/api/search?q=${encodeURIComponent("in:chats tavern",)}`,);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.chats.map((c,) => c.chatId),).toContain(chatId,);
    expect(body.messages,).toEqual([],);
    expect(body.assets,).toEqual([],);
    expect(body.characters,).toEqual([],);
    expect(body.notices,).toBeUndefined();
  });

  test("DSL chat field predicates AND with free text and negate", async () => {
    const positive = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats mode:story tavern",)}`,
    );

    expect(positive.status,).toBe(200,);
    const positiveBody = (await positive.json()) as OmniBody;
    expect(positiveBody.chats.map((c,) => c.chatId),).toContain(chatId,);

    const negative = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats -mode:story tavern",)}`,
    );

    expect(negative.status,).toBe(200,);
    const negativeBody = (await negative.json()) as OmniBody;
    expect(negativeBody.chats,).toEqual([],);
  });

  test("DSL character type, name, and negation filter actors", async () => {
    const character = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:characters type:character",)}`,
    );

    expect(character.status,).toBe(200,);
    const characterBody = (await character.json()) as OmniBody;
    expect(characterBody.characters.map((c,) => c.name),).toEqual(["Barkeep",],);

    const negated = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:characters -type:character",)}`,
    );

    expect(negated.status,).toBe(200,);
    const negatedBody = (await negated.json()) as OmniBody;
    expect(negatedBody.characters.map((c,) => c.name),).toEqual(["Test User Actor",],);

    const named = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:characters name:barkeep",)}`,
    );

    expect(named.status,).toBe(200,);
    const namedBody = (await named.json()) as OmniBody;
    expect(namedBody.characters.map((c,) => c.name),).toEqual(["Barkeep",],);
  });

  test("DSL created-by and owner resolve id, handle, and me inside visibility", async () => {
    const me = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats created-by:me tavern",)}`,
    );

    expect(me.status,).toBe(200,);
    const meBody = (await me.json()) as OmniBody;
    expect(meBody.chats.map((c,) => c.chatId),).toContain(chatId,);

    const handle = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent(`in:chats created-by:u-${userId} tavern`,)}`,
    );

    expect(handle.status,).toBe(200,);
    const handleBody = (await handle.json()) as OmniBody;
    expect(handleBody.chats.map((c,) => c.chatId),).toContain(chatId,);

    const unresolved = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats created-by:ghost tavern",)}`,
    );

    expect(unresolved.status,).toBe(200,);
    const unresolvedBody = (await unresolved.json()) as OmniBody;
    expect(unresolvedBody.chats,).toEqual([],);
    expect(unresolvedBody.notices,).toContainEqual({
      code: "unresolved-value",
      field: "created-by",
      surface: "chats",
    },);

    const owner = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:characters owner:me",)}`,
    );

    expect(owner.status,).toBe(200,);
    const ownerBody = (await owner.json()) as OmniBody;
    expect(ownerBody.characters.map((c,) => c.name),).toEqual(["Test User Actor",],);
  });

  test("DSL participant resolves visible actors and reports unresolved values", async () => {
    const res = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent('in:chats participant:"Test User Actor" tavern',)}`,
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.chats.map((c,) => c.chatId),).toContain(chatId,);

    const me = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats participant:me tavern",)}`,
    );

    expect(me.status,).toBe(200,);
    const meBody = (await me.json()) as OmniBody;
    expect(meBody.chats.map((c,) => c.chatId),).toContain(chatId,);

    const ghost = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats participant:ghost tavern",)}`,
    );

    expect(ghost.status,).toBe(200,);
    const ghostBody = (await ghost.json()) as OmniBody;
    expect(ghostBody.chats,).toEqual([],);
    expect(ghostBody.notices,).toContainEqual({
      code: "unresolved-value",
      field: "participant",
      surface: "chats",
    },);
  });

  test("DSL unsupported field is ignored with a notice, not an error or empty", async () => {
    const res = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats tag:foo",)}`,
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.chats.length,).toBeGreaterThan(0,);
    expect(body.notices,).toContainEqual({
      code: "unsupported-field",
      field: "tag",
      surface: "chats",
    },);
  });

  test("malformed DSL falls back to plain with a malformed notice", async () => {
    const res = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent('in:chats "tavern',)}`,
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as OmniBody;
    expect(body.notices,).toEqual([{ code: "malformed", },],);
  });
});
