// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the per-chat Author's Note:
 *   PUT /api/chats/:id          { authorNote }  (null clears -> actor default)
 *   GET /api/chats/:id/prompt-template           (effective note preview)
 *
 * Authority comes from `checkChatSettingsAccess` (creator/owner pass; a plain
 * member is 403). The note persists in `chats.author_note`.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { manageRoutes, } from "./manage";
import { promptTemplateRoutes, } from "./prompt-template";

const OWNER_ID = "u-owner";
const MEMBER_ID = "u-member";
const CHARACTER_ID = "a-character";
const ACTOR_NOTE = "Actor default note";
const CHAT_ID = crypto.randomUUID();

/** Build the chat routes with a fixed session identity injected. */
function makeApp(db: Kysely<DB>, userId: string | null, userRole: string | null = "user",) {
  const config = createConfigSchema().defaults as Config;
  return new Elysia()
    // Mirror chatsRoutes: keep the raw JSON text so manage.ts can tell an
    // explicit field from an Elysia-injected default.
    .onParse(async (ctx: any, contentType: string,) => {
      if (!contentType.includes("application/json",)) { return; }
      const text = await ctx.request.text();
      (ctx as { rawBodyText?: string }).rawBodyText = text;
      return JSON.parse(text,);
    },)
    .derive(() => ({ userId, userRole, }))
    .use(manageRoutes({ database: db, config, },),)
    .use(promptTemplateRoutes({ database: db, config, },),);
}

/** Seed an owner-created chat with a character actor and a plain member. */
async function seed(db: Kysely<DB>,): Promise<void> {
  for (const id of [OWNER_ID, MEMBER_ID,]) {
    await insertUsers(db, `name-${id}`, id, { id, } as never,);
    await insertActors(db, id, { id, user_id: id, owner_id: id, } as never,);
  }

  await insertActors(db, "Narrator", {
    id: CHARACTER_ID,
    actor_type: "character",
    owner_id: OWNER_ID,
    post_history_instructions: ACTOR_NOTE,
  } as never,);

  await insertChats(db, "Noted", OWNER_ID, { id: CHAT_ID, } as never,);
  await insertChatParticipants(db, CHAT_ID, OWNER_ID, { role_in_chat: "owner", } as never,);
  await insertChatParticipants(db, CHAT_ID, CHARACTER_ID, { role_in_chat: "member", } as never,);
  await insertChatParticipants(db, CHAT_ID, MEMBER_ID, { role_in_chat: "member", } as never,);
}

/** PUT a chat update body through the route app. */
function put(app: ReturnType<typeof makeApp>, body: unknown,): Promise<Response> {
  return app.handle(
    new Request(`http://localhost/api/chats/${CHAT_ID}`, {
      method: "PUT",
      headers: { "content-type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/** Read the persisted chat-level note. */
async function storedNote(db: Kysely<DB>,): Promise<string | null> {
  const row = await db.selectFrom("chats",).select("author_note",).where("id", "=", CHAT_ID,).executeTakeFirst();
  return row?.author_note ?? null;
}

describe("PUT /chats/:id authorNote", () => {
  test("owner saves the note and the chat detail returns it", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, OWNER_ID,);

    const res = await put(app, { authorNote: "Chat note", },);
    expect(res.status,).toBe(200,);
    expect(await storedNote(db,),).toBe("Chat note",);

    const detail = await app.handle(new Request(`http://localhost/api/chats/${CHAT_ID}`,),);
    const body = await detail.json() as { author_note: string | null };
    expect(body.author_note,).toBe("Chat note",);
  });

  test("owner clears the note with null", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, OWNER_ID,);

    await put(app, { authorNote: "temp note", },);
    const res = await put(app, { authorNote: null, },);
    expect(res.status,).toBe(200,);
    expect(await storedNote(db,),).toBeNull();
  });

  test("a whitespace-only note is stored as NULL and echoed as null", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, OWNER_ID,);

    await put(app, { authorNote: "real note", },);
    const res = await put(app, { authorNote: "   \n\t ", },);
    expect(res.status,).toBe(200,);
    expect(await storedNote(db,),).toBeNull();

    const detail = await app.handle(new Request(`http://localhost/api/chats/${CHAT_ID}`,),);
    const body = await detail.json() as { author_note: string | null };
    expect(body.author_note,).toBeNull();
  });

  test("a plain member is 403 and nothing is written", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, MEMBER_ID,);

    const res = await put(app, { authorNote: "not allowed", },);
    expect(res.status,).toBe(403,);
    expect(await storedNote(db,),).toBeNull();
  });
});

describe("POST /chats/:id/convert-to-group", () => {
  const convert = (app: ReturnType<typeof makeApp>,) =>
    app.handle(new Request(`http://localhost/api/chats/${CHAT_ID}/convert-to-group`, { method: "POST", },),);

  test("owner converts a solo chat, the speaker joins, and the chat stays readable", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "owner", OWNER_ID, { id: OWNER_ID, } as never,);
    await insertActors(db, "owner", { id: OWNER_ID, user_id: OWNER_ID, owner_id: OWNER_ID, } as never,);
    await insertActors(db, "Char", {
      id: CHARACTER_ID,
      actor_type: "character",
      owner_id: OWNER_ID,
    } as never,);

    await insertChats(db, "Solo", OWNER_ID, { id: CHAT_ID, } as never,);
    await insertChatParticipants(db, CHAT_ID, OWNER_ID, { role_in_chat: "owner", } as never,);
    // The character has spoken but is not yet on the roster.
    await insertMessages(db, CHAT_ID, CHARACTER_ID, MessageRole.Character, "Hello there",);
    const app = makeApp(db, OWNER_ID,);

    const res = await convert(app,);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; addedParticipantIds: string[] };
    expect(body.ok,).toBe(true,);
    expect(body.addedParticipantIds,).toEqual([CHARACTER_ID,],);

    const chat = await db.selectFrom("chats",).select("type",).where("id", "=", CHAT_ID,).executeTakeFirst();
    expect(chat?.type,).toBe("group",);
    const participant = await db
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", CHAT_ID,)
      .where("actor_id", "=", CHARACTER_ID,)
      .executeTakeFirst();

    expect(participant?.actor_id,).toBe(CHARACTER_ID,);

    const detail = await app.handle(new Request(`http://localhost/api/chats/${CHAT_ID}`,),);
    expect(detail.status,).toBe(200,);
  });

  test("an already-group chat is 409 and the type is unchanged", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "owner", OWNER_ID, { id: OWNER_ID, } as never,);
    await insertActors(db, "owner", { id: OWNER_ID, user_id: OWNER_ID, owner_id: OWNER_ID, } as never,);
    await insertChats(db, "Group", OWNER_ID, { id: CHAT_ID, type: "group", } as never,);
    await insertChatParticipants(db, CHAT_ID, OWNER_ID, { role_in_chat: "owner", } as never,);
    const app = makeApp(db, OWNER_ID,);

    const res = await convert(app,);
    expect(res.status,).toBe(409,);
    const chat = await db.selectFrom("chats",).select("type",).where("id", "=", CHAT_ID,).executeTakeFirst();
    expect(chat?.type,).toBe("group",);
  });

  test("a plain member is 403 and the type is unchanged", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "owner", OWNER_ID, { id: OWNER_ID, } as never,);
    await insertActors(db, "owner", { id: OWNER_ID, user_id: OWNER_ID, owner_id: OWNER_ID, } as never,);
    await insertUsers(db, "member", MEMBER_ID, { id: MEMBER_ID, } as never,);
    await insertActors(db, "member", { id: MEMBER_ID, user_id: MEMBER_ID, owner_id: MEMBER_ID, } as never,);
    await insertChats(db, "Solo", OWNER_ID, { id: CHAT_ID, } as never,);
    await insertChatParticipants(db, CHAT_ID, MEMBER_ID, { role_in_chat: "member", } as never,);
    const app = makeApp(db, MEMBER_ID,);

    const res = await convert(app,);
    expect(res.status,).toBe(403,);
    const chat = await db.selectFrom("chats",).select("type",).where("id", "=", CHAT_ID,).executeTakeFirst();
    expect(chat?.type,).toBe("direct",);
  });

  test("an unknown chat is 404", async () => {
    const { db, } = await createTestDb();
    const app = makeApp(db, OWNER_ID,);

    const res = await convert(app,);
    expect(res.status,).toBe(404,);
  });
});

describe("GET /chats/:id/prompt-template author note preview", () => {
  test("reflects the chat override, then the actor default after clearing", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, OWNER_ID,);

    const preview = async () => {
      const res = await app.handle(new Request(`http://localhost/api/chats/${CHAT_ID}/prompt-template`,),);
      expect(res.status,).toBe(200,);
      return await res.json() as {
        authorNote: string | null;
        authorNoteOverride: string | null;
        authorNoteDefault: string | null;
      };
    };

    await put(app, { authorNote: "Chat note", },);
    expect(await preview(),).toMatchObject({
      authorNote: "Chat note",
      authorNoteOverride: "Chat note",
      authorNoteDefault: ACTOR_NOTE,
    },);

    await put(app, { authorNote: null, },);
    expect(await preview(),).toMatchObject({
      authorNote: ACTOR_NOTE,
      authorNoteOverride: null,
      authorNoteDefault: ACTOR_NOTE,
    },);
  });
});

describe("POST /chats/:id/rename", () => {
  const rename = (app: ReturnType<typeof makeApp>, chatId: string, name: string,) =>
    app.handle(
      new Request(`http://localhost/api/chats/${chatId}/rename`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ name, },),
      },),
    );

  test("unknown chat returns 404", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, OWNER_ID,);

    const res = await rename(app, crypto.randomUUID(), "New Name",);
    expect(res.status,).toBe(404,);
  });

  test("plain member on an existing chat still returns 403 and does not rename", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, MEMBER_ID,);

    const res = await rename(app, CHAT_ID, "Member Rename",);
    expect(res.status,).toBe(403,);

    const row = await db.selectFrom("chats",).select("name",).where("id", "=", CHAT_ID,).executeTakeFirst();
    expect(row?.name,).toBe("Noted",);
  });

  test("owner renames successfully", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, OWNER_ID,);

    const res = await rename(app, CHAT_ID, "Renamed Chat",);
    expect(res.status,).toBe(200,);

    const row = await db.selectFrom("chats",).select("name",).where("id", "=", CHAT_ID,).executeTakeFirst();
    expect(row?.name,).toBe("Renamed Chat",);
  });
});
