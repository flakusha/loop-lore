// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-import route tests: loop-lore JSON round-trip, SillyTavern JSONL,
 * ownership, and the malformed / empty / oversized / unauthorized rejections.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { MAX_IMPORT_BYTES, } from "../../chat/import/normalizer";
import type { Config, } from "../../config/schema";
import { AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertAssets, insertUsers, } from "../../test-utils/insert-helpers";
import { chatImportRoutes, } from "./import";

const testConfig = {
  assistant: { enabled: false, },
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
  generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
  nsfw: { allowNsfw: true, nsfwMinAge: 18, },
} as unknown as Config;

const USER_ID = "import-user";

/** Seed the session user and its actor row (both are FKs on `chats`). */
async function seed(db: Kysely<DB>,): Promise<void> {
  await insertUsers(db, "import-user", "Ada", { id: USER_ID, } as never,);
  await insertActors(db, "Ada", { id: USER_ID, user_id: USER_ID, owner_id: USER_ID, } as never,);
}

/**
 * Build the chats plugin with a fixed session identity.
 * @param db
 * @param userId
 */
function makeApp(db: Kysely<DB>, userId: string | null,) {
  return new Elysia()
    .derive({ as: "scoped", }, () => ({ userId, userRole: "user", }),)
    .use(chatImportRoutes({ database: db, config: testConfig, },),);
}

/** POST an import body and return the response. */
function postImport(
  app: { handle(request: Request,): Promise<Response> },
  body: Record<string, unknown>,
): Promise<Response> {
  return app.handle(
    new Request("http://localhost/api/chats/import", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/** A loop-lore JSON export with two speakers. */
const LOOP_LORE_EXPORT = JSON.stringify({
  chat: {
    id: "source-chat",
    name: "Round trip",
    type: "direct",
    mode: "story",
    created_at: "2024-01-02 03:04:05",
    author_note: "Keep it terse",
  },
  messages: [
    {
      id: "m1",
      role: "user",
      author: "Ada",
      content: "Hi there",
      created_at: "2024-01-02 03:04:05",
      model_id: null,
      token_count: 2,
    },
    {
      id: "m2",
      role: "assistant",
      author: "Merlin",
      content: "Well met",
      created_at: "2024-01-02 03:05:05",
      model_id: "m",
      token_count: 2,
    },
    {
      id: "m3",
      role: "assistant",
      author: "Merlin",
      parent_id: "m2",
      content: "Again",
      created_at: "2024-01-02 03:06:05",
      model_id: "m",
      token_count: 1,
    },
  ],
  exported_at: "2026-01-01T00:00:00.000Z",
},);

/** Read the chat row created by an import. */
async function readChat(db: Kysely<DB>, chatId: string,) {
  return await db
    .selectFrom("chats",)
    .select(["id", "name", "type", "mode", "created_by", "author_note", "created_at",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();
}

/** Read a chat's messages with their speaker display names. */
async function readMessages(db: Kysely<DB>, chatId: string,) {
  return await db
    .selectFrom("messages",)
    .innerJoin("actors", "actors.id", "messages.actor_id",)
    .select([
      "messages.id",
      "messages.role",
      "messages.content_plaintext",
      "messages.created_at",
      "messages.parent_id",
      "messages.attachments",
      "messages.model_id",
      "messages.token_count_total",
      "actors.display_name",
    ],)
    .where("messages.chat_id", "=", chatId,)
    .orderBy("messages.created_at", "asc",)
    .execute();
}

describe("POST /api/chats/import", () => {
  test("round-trips a loop-lore JSON export into a chat owned by the caller", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postImport(makeApp(db, USER_ID,), { content: LOOP_LORE_EXPORT, },);
    const body = await res.json() as { chatId: string; name: string; imported: number; skipped: number };

    expect(res.status,).toBe(201,);
    expect(body.name,).toBe("Round trip",);
    expect(body.imported,).toBe(3,);
    expect(body.skipped,).toBe(0,);

    const chat = await readChat(db, body.chatId,);
    expect(chat,).toMatchObject({
      name: "Round trip",
      type: "direct",
      mode: "story",
      created_by: USER_ID,
      author_note: "Keep it terse",
      created_at: "2024-01-02 03:04:05",
    },);

    const messages = await readMessages(db, body.chatId,);
    expect(
      messages.map((
        m,
      ) => [m.role, m.display_name, m.content_plaintext, m.created_at, m.model_id, m.token_count_total,]),
    ).toEqual([
      ["user", "Ada", "Hi there", "2024-01-02 03:04:05", null, 2,],
      ["assistant", "Merlin", "Well met", "2024-01-02 03:05:05", "m", 2,],
      ["assistant", "Merlin", "Again", "2024-01-02 03:06:05", "m", 1,],
    ],);

    // The export's parent id is remapped to the imported message's new id.
    expect(messages[2]!.parent_id,).toBe(messages[1]!.id,);

    // One actor for the repeated character speaker; the user turn uses the caller.
    const merlin = await db.selectFrom("actors",).select("id",)
      .where("display_name", "=", "Merlin",).execute();

    expect(merlin,).toHaveLength(1,);

    await db.destroy();
  });

  test("round-trips an owned attachment through the import route", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const assetId = await insertAssets(db, USER_ID, "pic.png", "image/png", AssetType.Image, 10, "pic.png",);
    const attachments = [{ assetId, order: 0, caption: "map", label: "image", },];
    const content = JSON.stringify({
      chat: { name: "With media", type: "direct", mode: "story", },
      messages: [{
        id: "m1",
        role: "user",
        author: "Ada",
        content: "see attachment",
        created_at: "2024-01-02 03:04:05",
        attachments,
      },],
    },);

    const res = await postImport(makeApp(db, USER_ID,), { content, },);
    const body = await res.json() as { chatId: string; warnings: string[] };

    expect(res.status,).toBe(201,);
    expect(body.warnings.some((w,) => w.includes("could not be restored",)),).toBe(false,);
    const messages = await readMessages(db, body.chatId,);
    expect(JSON.parse(messages[0]!.attachments ?? "[]",),).toEqual(attachments,);

    await db.destroy();
  });

  test("imports a note-less export with a null author's note", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const content = JSON.stringify({
      chat: { name: "No note", type: "direct", mode: "story", },
      messages: [{ role: "user", content: "hello", },],
    },);

    const res = await postImport(makeApp(db, USER_ID,), { content, },);
    const body = await res.json() as { chatId: string };

    expect(res.status,).toBe(201,);
    const chat = await readChat(db, body.chatId,);
    expect(chat?.author_note,).toBeNull();

    await db.destroy();
  });

  test("imports a SillyTavern JSONL transcript and maps user/character turns", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const content = [
      JSON.stringify({ user_name: "Ada", character_name: "Merlin", create_date: "2024-01-02", },),
      JSON.stringify({ name: "Ada", is_user: true, mes: "Hello", send_date: "2024-01-02T03:04:05.000Z", },),
      JSON.stringify({ name: "Merlin", is_user: false, mes: "Greetings", send_date: "2024-01-02T03:05:05.000Z", },),
    ].join("\n",);

    const res = await postImport(makeApp(db, USER_ID,), { content, filename: "Merlin.jsonl", },);
    const body = await res.json() as { chatId: string; format: string; warnings: string[] };

    expect(res.status,).toBe(201,);
    expect(body.format,).toBe("sillytavern",);
    expect(body.warnings.some((w,) => w.includes("Attachments",)),).toBe(true,);

    const chat = await readChat(db, body.chatId,);
    expect(chat?.name,).toBe("Merlin",);

    const messages = await readMessages(db, body.chatId,);
    expect(messages.map((m,) => [m.role, m.display_name, m.content_plaintext,]),).toEqual([
      ["user", "Ada", "Hello",],
      ["character", "Merlin", "Greetings",],
    ],);

    await db.destroy();
  });

  test("rejects a file that is not a recognizable chat", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postImport(makeApp(db, USER_ID,), { content: "{not valid", },);
    const body = await res.json() as { error: string };

    expect(res.status,).toBe(400,);
    expect(body.error,).toContain("Unrecognized",);

    await db.destroy();
  });

  test("rejects an empty file", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postImport(makeApp(db, USER_ID,), { content: "", },);

    expect(res.status,).toBe(400,);
    await db.destroy();
  });

  test("rejects an oversized file at the schema layer", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postImport(makeApp(db, USER_ID,), { content: "a".repeat(MAX_IMPORT_BYTES + 1,), },);

    // Elysia schema validation rejects before the handler/normalizer runs.
    expect(res.status,).toBe(422,);
    await db.destroy();
  });

  test("requires authentication", async () => {
    const { db, } = await createTestDb();

    const res = await postImport(makeApp(db, null,), { content: LOOP_LORE_EXPORT, },);

    expect(res.status,).toBe(401,);
    await db.destroy();
  });
});
