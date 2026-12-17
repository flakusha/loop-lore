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
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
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
