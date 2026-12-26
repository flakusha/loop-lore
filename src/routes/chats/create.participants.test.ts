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
import { type Kysely, sql, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { seedWelcomeMessages, } from "./create-seed";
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

  test("a participant owned by another user is rejected 403 and no chat row is written", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const OTHER_ID = "participant-other";
    await insertUsers(db, "participant-other", "Other", { id: OTHER_ID, } as never,);
    await insertActors(db, "Foreign", { id: "actor-foreign", user_id: OTHER_ID, owner_id: OTHER_ID, } as never,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Foreign participant",
      participantIds: ["actor-alice", "actor-foreign",],
    },);

    const body = await res.json() as { error?: string };

    expect(res.status,).toBe(403,);
    expect(body.error,).toContain("actor-foreign",);
    expect(await countChats(db, "Foreign participant",),).toBe(0,);
    await db.destroy();
  });

  test("an actor owned via owner_id only is accepted", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Owned", { id: "actor-owned", owner_id: USER_ID, } as never,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Owner-only participant",
      participantIds: ["actor-owned",],
    },);

    expect(res.status,).toBe(201,);
    const participants = await participantsOf(db, "Owner-only participant",);
    expect(participants.some((p,) => p.actor_id === "actor-owned"),).toBe(true,);
    await db.destroy();
  });

  test("happy path persists the chat and its greeting", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Greeter", {
      id: "actor-greeter",
      owner_id: USER_ID,
      welcome_message: "Welcome aboard.",
      alternate_greetings: null,
    } as never,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Greeting happy path",
      participantIds: ["actor-greeter",],
    },);

    expect(res.status,).toBe(201,);
    const created = await res.json() as { id?: string };
    const messages = await db
      .selectFrom("messages",)
      .select(["actor_id", "content_plaintext", "content",],)
      .where("chat_id", "=", created.id!,)
      .execute();

    expect(messages,).toHaveLength(1,);
    expect(messages[0]?.actor_id,).toBe("actor-greeter",);
    expect(messages[0]?.content_plaintext ?? messages[0]?.content,).toBe("Welcome aboard.",);
    await db.destroy();
  });

  test("a greeting failure rolls back the chat and every message", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Good", {
      id: "actor-good",
      owner_id: USER_ID,
      welcome_message: "First greeting.",
      alternate_greetings: null,
    } as never,);

    await insertActors(db, "Bad", {
      id: "actor-bad",
      owner_id: USER_ID,
      welcome_message: "Boom greeting.",
      alternate_greetings: null,
    } as never,);

    // Fail the second greeting insert; whatever order the loop seeds in,
    // the whole create+seed transaction must roll back.
    await sql`CREATE TRIGGER fail_bad_greeting BEFORE INSERT ON messages WHEN NEW.actor_id = 'actor-bad' BEGIN SELECT RAISE(ABORT, 'injected greeting failure'); END`
      .execute(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Atomic greeting failure",
      participantIds: ["actor-good", "actor-bad",],
    },);

    expect(res.status,).toBe(500,);
    expect(await countChats(db, "Atomic greeting failure",),).toBe(0,);
    const messages = await db.selectFrom("messages",).select("id",).execute();
    const participants = await db.selectFrom("chat_participants",).select("actor_id",).execute();
    expect(messages,).toHaveLength(0,);
    expect(participants,).toHaveLength(0,);
    await db.destroy();
  });

  test("seedWelcomeMessages defers auto-generation to the caller instead of firing it inline", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertChats(db, "Deferral", USER_ID, { id: "chat-defer", encryption_level: "none", },);
    await db.insertInto("chat_participants",).values({
      chat_id: "chat-defer",
      actor_id: "actor-alice",
      role_in_chat: "member",
      talkativity: 5,
    } as never,).execute();

    // Alice has no greeting: seeding returns the auto-gen candidate flag
    // for the caller to act on AFTER commit, and seeds nothing itself.
    const shouldAutoGenerate = await seedWelcomeMessages(
      db,
      "chat-defer",
      { participantIds: ["actor-alice",], },
      { database: db, config: testConfig, } as never,
      USER_ID,
    );

    expect(shouldAutoGenerate,).toBe(true,);
    const messages = await db.selectFrom("messages",).select("id",).where("chat_id", "=", "chat-defer",).execute();
    expect(messages,).toHaveLength(0,);
    await db.destroy();
  });
});
