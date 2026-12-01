// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Trust-boundary tests for `POST /api/chats` participant ids.
 *
 * `chat_participants.actor_id` references `actors.id`, so an unknown
 * participant id must be rejected with a 400 instead of yielding a 201 with
 * the participant silently missing.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { chatsRoutes, } from "./index";

const testConfig = {
  assistant: { enabled: false, },
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
  generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
  nsfw: { allowNsfw: true, nsfwMinAge: 18, },
} as unknown as Config;

const USER_ID = "participant-creator";

/** Seed the session user plus its actor row (both are FKs on `chats`). */
async function seed(db: Kysely<DB>,): Promise<void> {
  await insertUsers(db, "participant-creator", "Creator", { id: USER_ID, } as never,);
  await insertActors(db, "Creator", { id: USER_ID, user_id: USER_ID, owner_id: USER_ID, } as never,);
  await insertActors(db, "Alice", { id: "actor-alice", user_id: USER_ID, owner_id: USER_ID, } as never,);
}

/**
 * Build the chats plugin with a fixed session identity injected.
 * @param db
 * @param userId
 */
function makeApp(db: Kysely<DB>, userId: string | null,) {
  return new Elysia()
    .derive({ as: "scoped", }, () => ({ userId, userRole: "user", }),)
    .use(chatsRoutes({ database: db, config: testConfig, },),);
}

/** POST a chat-creation body and return the response. */
function postChat(
  app: { handle(request: Request,): Promise<Response> },
  body: Record<string, unknown>,
): Promise<Response> {
  return app.handle(
    new Request("http://localhost/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/** Count the chats rows carrying the given name. */
async function countChats(db: Kysely<DB>, name: string,): Promise<number> {
  const rows = await db
    .selectFrom("chats",)
    .select("id",)
    .where("name", "=", name,)
    .execute();

  return rows.length;
}

/** Read the participant rows of the chat carrying the given name. */
async function participantsOf(
  db: Kysely<DB>,
  name: string,
): Promise<{ actor_id: string; role_in_chat: string }[]> {
  const chat = await db
    .selectFrom("chats",)
    .select("id",)
    .where("name", "=", name,)
    .executeTakeFirst();

  if (!chat) { return []; }

  return await db
    .selectFrom("chat_participants",)
    .select(["actor_id", "role_in_chat",],)
    .where("chat_id", "=", chat.id,)
    .execute();
}

describe("chats/create — participant trust boundary", () => {
  test("an unknown participant id is rejected and no chat row is written", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Ghost participant",
      participantIds: ["actor-alice", "actor-ghost",],
    },);

    const body = await res.json() as { error?: string };

    expect(res.status,).toBe(400,);
    expect(body.error,).toContain("actor-ghost",);
    expect(await countChats(db, "Ghost participant",),).toBe(0,);
    await db.destroy();
  });

  test("the creator listed as participant keeps a single participant row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Self participant",
      participantIds: [USER_ID, USER_ID,],
    },);

    expect(res.status,).toBe(201,);
    const participants = await participantsOf(db, "Self participant",);
    expect(participants.filter((p,) => p.actor_id === USER_ID),).toHaveLength(1,);
    expect(participants[0]?.role_in_chat,).toBe("owner",);
    await db.destroy();
  });

  test("a repeated participant id yields one participant row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Repeated participant",
      participantIds: ["actor-alice", "actor-alice",],
    },);

    expect(res.status,).toBe(201,);
    const participants = await participantsOf(db, "Repeated participant",);
    expect(participants.filter((p,) => p.actor_id === "actor-alice"),).toHaveLength(1,);
    await db.destroy();
  });
});
