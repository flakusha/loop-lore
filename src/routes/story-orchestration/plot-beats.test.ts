// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plot-autopilot route tests: owner-gated beat proposal + acceptance from a
 * real story chat, with the existing PlotAutopilot + steering storage.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { QuestType, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatOwners,
  insertChats,
  insertQuests,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { storyOrchestrationRoutes, } from "./index";

const USER_ID = "plot-beats-user";
const MISSING_CHAT = "00000000-0000-4000-8000-000000000000";
const testConfig = {
  byoKey: { enabled: false, encryptionKey: "", },
  nsfw: { allowNsfw: false, },
  generation: { defaultProvider: "stub", defaultModels: {}, providers: { openaiCompatible: [], }, },
  templates: { llm: { systemPrompts: {}, }, },
} as unknown as Config;

/** @returns an Elysia app with the story-orchestration routes mounted. */
function makeApp(db: Kysely<DB>, userId = USER_ID,) {
  return new Elysia({ name: "test-plot-beats", },)
    .derive(() => ({ userId, userRole: "user" as const, }))
    .use(storyOrchestrationRoutes({ database: db, config: testConfig, },),);
}

/**
 * @param method
 * @param url
 * @param body
 * @returns request with a JSON content-type when a body is supplied
 */
function request(method: string, url: string, body?: unknown,): Request {
  return new Request(url, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json", }, body: JSON.stringify(body,), }),
  },);
}

describe("story plot autopilot routes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "plot-beats", "Plot Beats", { id: USER_ID, },);
  },);

  afterAll(() => {
    sqlite.close();
  },);

  /** @returns world id with one actor for quest creator FK. */
  async function seedWorld(): Promise<{ worldId: string; actorId: string }> {
    const worldId = crypto.randomUUID();
    await insertWorlds(db, USER_ID, "Plot World", { id: worldId, },);
    const actorId = crypto.randomUUID();
    await insertActors(db, "GM", { id: actorId, },);
    return { worldId, actorId, };
  }

  /**
   * @param worldId world to attach; null for a world-less chat
   * @returns chat id
   */
  async function seedChat(worldId: string | null,): Promise<string> {
    const chatId = crypto.randomUUID();
    await insertChats(db, "Plot Chat", USER_ID, { id: chatId, mode: "story", world_id: worldId, },);
    return chatId;
  }

  test("propose drafts quest-linked beats from active quest milestones", async () => {
    const { worldId, actorId, } = await seedWorld();
    const chatId = await seedChat(worldId,);
    const questId = await insertQuests(db, worldId, actorId, "Slay the dragon", QuestType.Destruction, 100, {
      status: "active",
      progress: 10,
      config: JSON.stringify({ type: "destruction", },),
      narrative_hooks: JSON.stringify([{ progress: 25, narrative: "The dragon stirs.", },],),
    },);

    const res = await makeApp(db,).handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/propose`, { count: 1, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { beats: { title: string; questId?: string }[] };
    expect(body.beats,).toHaveLength(1,);
    expect(body.beats[0]!.questId,).toBe(questId,);
    expect(body.beats[0]!.title,).toContain("The dragon stirs.",);
  });

  test("accept writes a may-manifest steering row for the chat world", async () => {
    const { worldId, } = await seedWorld();
    const chatId = await seedChat(worldId,);

    const res = await makeApp(db,).handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/accept`, {
        title: "The ritual",
        description: "The cult begins its ritual.",
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await res.json(),).toMatchObject({ ok: true, },);

    const steerings = await db.selectFrom("world_event_steerings",).selectAll().where("world_id", "=", worldId,)
      .execute();

    expect(steerings,).toHaveLength(1,);
    expect(steerings[0]!.may_manifest,).toBe(1,);
    expect(steerings[0]!.description,).toContain("The cult begins its ritual.",);
  });

  test("propose + accept reject a chat without a world (400)", async () => {
    const chatId = await seedChat(null,);
    const app = makeApp(db,);

    const propose = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/propose`, {},),
    );

    expect(propose.status,).toBe(400,);

    const accept = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/accept`, { title: "t", description: "d", },),
    );

    expect(accept.status,).toBe(400,);
  });

  test("propose + accept reject an anonymous caller (401)", async () => {
    const { worldId, } = await seedWorld();
    const chatId = await seedChat(worldId,);
    const app = new Elysia({ name: "test-plot-anon", },)
      .use(storyOrchestrationRoutes({ database: db, config: testConfig, },),);

    const propose = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/propose`, {},),
    );

    expect(propose.status,).toBe(401,);

    const accept = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/accept`, { title: "t", description: "d", },),
    );

    expect(accept.status,).toBe(401,);
  });

  test("propose + accept reject a non-owner (403)", async () => {
    const { worldId, } = await seedWorld();
    const chatId = await seedChat(worldId,);
    const otherUserId = crypto.randomUUID();
    await insertUsers(db, "plot-other", "Plot Other", { id: otherUserId, },);
    const app = makeApp(db, otherUserId,);

    const propose = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/propose`, {},),
    );

    expect(propose.status,).toBe(403,);

    const accept = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/accept`, { title: "t", description: "d", },),
    );

    expect(accept.status,).toBe(403,);
  });

  test("propose + accept 404 for an unknown chat", async () => {
    const app = makeApp(db,);
    const propose = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${MISSING_CHAT}/story/plot/propose`, {},),
    );

    expect(propose.status,).toBe(404,);
    const accept = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${MISSING_CHAT}/story/plot/accept`, {
        title: "t",
        description: "d",
      },),
    );

    expect(accept.status,).toBe(404,);
  });

  test("propose rejects an out-of-range count (422)", async () => {
    const { worldId, } = await seedWorld();
    const chatId = await seedChat(worldId,);
    const res = await makeApp(db,).handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/propose`, { count: 0, },),
    );

    expect(res.status,).toBe(422,);
  });

  test("co-owner can propose and accept", async () => {
    const { worldId, } = await seedWorld();
    const chatId = await seedChat(worldId,);
    const coOwnerId = crypto.randomUUID();
    await insertUsers(db, "plot-co", "Plot Co", { id: coOwnerId, },);
    await insertChatOwners(db, chatId, coOwnerId,);
    const app = makeApp(db, coOwnerId,);

    const propose = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/propose`, {},),
    );

    expect(propose.status,).toBe(200,);
    const accept = await app.handle(
      request("POST", `http://localhost/api/v1/chats/${chatId}/story/plot/accept`, { title: "t", description: "d", },),
    );

    expect(accept.status,).toBe(200,);
  });
});
