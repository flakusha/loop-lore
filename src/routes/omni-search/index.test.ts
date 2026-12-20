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
  insertAssetTags,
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
let barkeepId: string;
let goldenChatId: string;
let goldenMessageId: string;
let goldenAssetId: string;
let tavernAssetId: string;

function app(user: string | null,): Elysia {
  return new Elysia({ name: "test-omni-search", },)
    .derive(() => ({ userId: user, userRole: "user", }))
    .use(omniSearchRoutes({ database: db, },),) as unknown as Elysia;
}

function appWith(dbOverride: Kysely<DB>, user: string | null,): Elysia {
  return new Elysia({ name: "test-omni-search-degraded", },)
    .derive(() => ({ userId: user, userRole: "user", }))
    .use(omniSearchRoutes({ database: dbOverride, },),) as unknown as Elysia;
}

function failingSelectFrom(table: string,): Kysely<DB> {
  return new Proxy(db, {
    get(target, prop, receiver,) {
      if (prop === "selectFrom") {
        const selectFrom = target.selectFrom.bind(target,) as (name: string,) => unknown;
        return (name: string,) => {
          if (name === table) { throw new Error(`simulated ${table} failure`,); }
          return selectFrom(name,);
        };
      }

      const value = Reflect.get(target, prop, receiver,);
      return typeof value === "function" ? value.bind(target,) : value;
    },
  },);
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
  barkeepId = uid();
  await insertActors(db, "Barkeep", {
    id: barkeepId,
    actor_type: "character",
    user_id: userId,
    owner_id: userId,
    visibility: "private",
  } as never,);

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

  tavernAssetId = uid();
  await insertAssets(db, userId, "Tavern interior.png", "image/png", AssetType.Image, 1024, "/t.png", {
    id: tavernAssetId,
    visibility: "private",
  } as never,);

  await insertAssetTags(db, tavernAssetId, "x", { scope: "global", },);

  goldenChatId = uid();
  await insertChats(db, "Barkeep Ledger", userId, {
    id: goldenChatId,
    mode: "story",
    visibility: "private",
  } as never,);

  await insertChatParticipants(db, goldenChatId, userId, {},);
  goldenMessageId = uid();
  await insertMessages(db, goldenChatId, userId, "user", "barkeep", {
    id: goldenMessageId,
    content_plaintext: "barkeep",
  },);

  goldenAssetId = uid();
  await insertAssets(db, userId, "Barkeep Map.png", "image/png", AssetType.Image, 512, "/b.png", {
    id: goldenAssetId,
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
    // N2: personas (actor_type user) are excluded from the characters group.
    expect(negatedBody.characters.map((c,) => c.name),).toEqual([],);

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
    // N1: owner arm keeps owned characters; N2 excludes the user persona.
    expect(ownerBody.characters.map((c,) => c.name),).toEqual(["Barkeep",],);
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

  test("golden plain-query snapshot is byte-identical to the pre-DSL response", async () => {
    const res = await get(app(userId,), "/api/search?q=barkeep",);
    expect(res.status,).toBe(200,);
    const expected = JSON.stringify({
      query: "barkeep",
      chats: [{
        chatId: goldenChatId,
        chatName: "Barkeep Ledger",
        characterName: "Test User Actor",
        characterAvatar: null,
      },],
      messages: [{ messageId: goldenMessageId, chatId: goldenChatId, snippet: "<mark>barkeep</mark>", },],
      assets: [{ assetId: goldenAssetId, filename: "Barkeep Map.png", matchScore: 0.95, },],
      characters: [{ characterId: barkeepId, name: "Barkeep", avatarAssetId: null, },],
      meta: { api_version: "1", },
    },);

    expect(await res.text(),).toBe(expected,);

    const emptyRes = await get(app(userId,), "/api/search?q=zzzznomatch",);
    expect(emptyRes.status,).toBe(200,);
    expect(await emptyRes.text(),).toBe(
      JSON.stringify({
        query: "zzzznomatch",
        chats: [],
        messages: [],
        assets: [],
        characters: [],
        meta: { api_version: "1", },
      },),
    );
  });

  test("colon-bearing plain queries stay plain with no notices key", async () => {
    for (
      const q of [
        "12:30",
        "16:9",
        "https://example.com/watch?v=1",
        "foo:bar",
      ]
    ) {
      const res = await get(app(userId,), `/api/search?q=${encodeURIComponent(q,)}`,);
      expect(res.status,).toBe(200,);
      const text = await res.text();
      const body = JSON.parse(text,) as OmniBody;
      expect(body.query,).toBe(q,);
      expect("notices" in body,).toBe(false,);
      expect(Object.keys(body,),).toEqual(["query", "chats", "messages", "assets", "characters", "meta",],);
    }
  });

  test("DSL visibility field filters chats and characters", async () => {
    const privateChats = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats visibility:private barkeep",)}`,
    );

    expect(privateChats.status,).toBe(200,);
    expect(((await privateChats.json()) as OmniBody).chats.map((c,) => c.chatId),).toContain(goldenChatId,);

    const publicChats = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats visibility:public barkeep",)}`,
    );

    expect(publicChats.status,).toBe(200,);
    expect(((await publicChats.json()) as OmniBody).chats,).toEqual([],);

    const negatedChats = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats -visibility:private barkeep",)}`,
    );

    expect(negatedChats.status,).toBe(200,);
    expect(((await negatedChats.json()) as OmniBody).chats,).toEqual([],);

    const privateChars = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:characters visibility:private name:barkeep",)}`,
    );

    expect(privateChars.status,).toBe(200,);
    expect(
      ((await privateChars.json()) as OmniBody).characters.map((c,) => c.name),
    ).toEqual(["Barkeep",],);

    const publicChars = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:characters visibility:public name:barkeep",)}`,
    );

    expect(publicChars.status,).toBe(200,);
    expect(((await publicChars.json()) as OmniBody).characters,).toEqual([],);
  });

  test("DSL field clauses never surface rows the caller cannot see", async () => {
    const stranger = uid();
    await insertUsers(db, `u-${stranger}`, "Stranger DSL", { id: stranger, } as never,);

    const existingOwner = await get(
      app(stranger,),
      `/api/search?q=${encodeURIComponent(`in:chats created-by:${userId} tavern`,)}`,
    );

    expect(existingOwner.status,).toBe(200,);
    const existingBody = (await existingOwner.json()) as OmniBody;
    expect(existingBody.chats,).toEqual([],);
    expect(existingBody.notices,).toEqual([{
      code: "unresolved-value",
      field: "created-by",
      surface: "chats",
    },],);

    const ghostOwner = await get(
      app(stranger,),
      `/api/search?q=${encodeURIComponent("in:chats created-by:ghost tavern",)}`,
    );

    expect(ghostOwner.status,).toBe(200,);
    const ghostBody = (await ghostOwner.json()) as OmniBody;
    expect(ghostBody.chats,).toEqual([],);
    expect(ghostBody.notices,).toEqual(existingBody.notices,);

    const hiddenActor = await get(
      app(stranger,),
      `/api/search?q=${encodeURIComponent(`in:characters owner:${userId}`,)}`,
    );

    expect(hiddenActor.status,).toBe(200,);
    const hiddenBody = (await hiddenActor.json()) as OmniBody;
    expect(hiddenBody.characters,).toEqual([],);
    expect(hiddenBody.notices,).toEqual([{
      code: "unresolved-value",
      field: "owner",
      surface: "characters",
    },],);

    const hiddenParticipant = await get(
      app(stranger,),
      `/api/search?q=${encodeURIComponent('in:chats participant:"Test User Actor" tavern',)}`,
    );

    expect(hiddenParticipant.status,).toBe(200,);
    const participantBody = (await hiddenParticipant.json()) as OmniBody;
    expect(participantBody.chats,).toEqual([],);
    expect(participantBody.notices,).toContainEqual({
      code: "unresolved-value",
      field: "participant",
      surface: "chats",
    },);
  });

  test("DSL bad values and LIKE metacharacters are safe and notice non-fatal", async () => {
    const badDate = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:chats visibility:private created:2026-13-40",)}`,
    );

    expect(badDate.status,).toBe(200,);
    const badBody = (await badDate.json()) as OmniBody;
    expect(badBody.notices,).toContainEqual({ code: "bad-range", field: "created", },);
    expect(badBody.chats.map((c,) => c.chatId),).toContain(chatId,);

    const literal = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:characters name:%",)}`,
    );

    expect(literal.status,).toBe(200,);
    expect(((await literal.json()) as OmniBody).characters,).toEqual([],);

    const unsupportedChars = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:characters tag:foo",)}`,
    );

    expect(unsupportedChars.status,).toBe(200,);
    const unsupportedBody = (await unsupportedChars.json()) as OmniBody;
    expect(unsupportedBody.characters.length,).toBeGreaterThan(0,);
    expect(unsupportedBody.notices,).toContainEqual({
      code: "unsupported-field",
      field: "tag",
      surface: "characters",
    },);
  });

  test("DSL mode degrades per surface when one surface fails", async () => {
    const noChats = await get(
      appWith(failingSelectFrom("chats",), userId,),
      `/api/search?q=${encodeURIComponent("tag:x tavern",)}`,
    );

    expect(noChats.status,).toBe(200,);
    const noChatsBody = (await noChats.json()) as OmniBody;
    expect(noChatsBody.chats,).toEqual([],);
    expect(noChatsBody.messages.length,).toBeGreaterThan(0,);
    expect(noChatsBody.assets.map((a,) => a.filename),).toContain("Tavern interior.png",);
    expect(noChatsBody.notices,).toContainEqual({
      code: "unsupported-field",
      field: "tag",
      surface: "chats",
    },);

    const noAssets = await get(
      appWith(failingSelectFrom("assets",), userId,),
      `/api/search?q=${encodeURIComponent("tag:x tavern",)}`,
    );

    expect(noAssets.status,).toBe(200,);
    const noAssetsBody = (await noAssets.json()) as OmniBody;
    expect(noAssetsBody.assets,).toEqual([],);
    expect(noAssetsBody.chats.map((c,) => c.chatId),).toContain(chatId,);
    expect(noAssetsBody.messages.length,).toBeGreaterThan(0,);
    expect(noAssetsBody.notices,).toContainEqual({
      code: "unsupported-field",
      field: "tag",
      surface: "chats",
    },);
  });

  test("DSL messages and assets clauses are wired through the route", async () => {
    const assetsRes = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:assets tag:x",)}`,
    );

    expect(assetsRes.status,).toBe(200,);
    const assetsBody = (await assetsRes.json()) as OmniBody;
    expect(assetsBody.assets.map((a,) => a.filename),).toEqual(["Tavern interior.png",],);

    const messagesRes = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent("in:messages role:user tavern",)}`,
    );

    expect(messagesRes.status,).toBe(200,);
    expect(((await messagesRes.json()) as OmniBody).messages.length,).toBeGreaterThan(0,);

    const unresolved = await get(
      app(userId,),
      `/api/search?q=${encodeURIComponent('in:assets belongs-to:chat:"Ghost Chat"',)}`,
    );

    expect(unresolved.status,).toBe(200,);
    const unresolvedBody = (await unresolved.json()) as OmniBody;
    expect(unresolvedBody.assets,).toEqual([],);
    expect(unresolvedBody.notices,).toContainEqual({
      code: "unresolved-value",
      field: "belongs-to",
      surface: "assets",
    },);
  });
});
