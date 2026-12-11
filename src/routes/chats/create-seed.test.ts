// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `seedWelcomeMessages` (extracted from `create.ts`): a character
 * participant's greeting lands as the first message; a chat with no
 * greeting actor and no LLM configured seeds nothing.
 */
import type { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { seedWelcomeMessages, } from "./create-seed";
import type { HandlerOpts, } from "./types";

let db: Kysely<DB>;
let sqlite: Database;

beforeEach(async () => {
  ({ db, sqlite, } = await createTestDb());
},);

afterEach(async () => {
  await db.destroy();
  sqlite.close();
},);

/** Minimal handler opts: seeding reads only `config` beyond the database. */
function makeOpts(): HandlerOpts {
  const config = {
    encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
    generation: { defaultProvider: "", providers: { openaiCompatible: [], }, },
  } as never;

  return { database: db, config, } as unknown as HandlerOpts;
}

describe("seedWelcomeMessages", () => {
  test("persists the character greeting as the first message of a none-tier chat", async () => {
    const userId = "user-seed";
    const actorId = "actor-seed";
    const chatId = "chat-seed";
    await insertUsers(db, "seed-user", "Seed User", { id: userId, },);
    await insertActors(db, "Greeter", {
      id: actorId,
      user_id: userId,
      welcome_message: "Welcome, traveller.",
      alternate_greetings: null,
    },);

    await insertChats(db, "Seeded", userId, { id: chatId, encryption_level: "none", },);
    await db.insertInto("chat_participants",).values({
      chat_id: chatId,
      actor_id: actorId,
      role_in_chat: "member",
      talkativity: 5,
    } as never,).execute();

    await seedWelcomeMessages(db, chatId, {}, makeOpts(), userId,);

    const rows = await db.selectFrom("messages",).select(["content", "key_id", "actor_id",],)
      .where("chat_id", "=", chatId,).execute();

    expect(rows,).toHaveLength(1,);
    expect(rows[0],).toMatchObject({ content: "Welcome, traveller.", key_id: null, actor_id: actorId, },);
  });

  test("seeds nothing when no participant has a greeting and no LLM is configured", async () => {
    const userId = "user-quiet";
    const chatId = "chat-quiet";
    await insertUsers(db, "quiet-user", "Quiet User", { id: userId, },);
    await insertChats(db, "Quiet", userId, { id: chatId, encryption_level: "none", },);

    await seedWelcomeMessages(db, chatId, { participantIds: ["actor-absent",], }, makeOpts(), userId,);

    const rows = await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute();
    expect(rows,).toHaveLength(0,);
  });
});
