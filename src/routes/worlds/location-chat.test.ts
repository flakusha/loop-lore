// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Location-chat auto-creation regression tests.
 *
 * A template row with null visibility must still yield a public, joinable
 * chat (the chat-privacy rules only admit public chats to join/discover),
 * and re-running creation for the same location must stay idempotent — the
 * pre-create guard matches on `visibility = "public"`.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { getChatSetupTemplate, } from "../../chat/service";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertLocations, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { createLocationChat, } from "./location-chat";

describe("createLocationChat default visibility", () => {
  let testDb: TestDb;
  let db: Kysely<DB>;
  let ownerId: string;
  let worldId: string;
  let locationId: string;

  beforeAll(async () => {
    try {
      createLogger({ level: "error", },);
    } catch { /* already initialized */ }

    testDb = await createTestDb();
    db = testDb.db;

    ownerId = uid();
    await db
      .insertInto("users",)
      .values({
        id: ownerId,
        username: `user-${ownerId}`,
        display_name: "Owner",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    await db
      .insertInto("actors",)
      .values({
        id: ownerId,
        actor_type: "user",
        display_name: "Owner",
        user_id: ownerId,
        owner_id: ownerId,
        agent_type: "none",
        settings: "{}",
        row_version: 0,
        visibility: "private",
        import_spec: "{}",
      },)
      .execute();

    worldId = await insertWorlds(db, ownerId, "Chat Visibility World", { id: uid(), } as never,);
    locationId = await insertLocations(db, worldId, "Chat Cavern", { id: uid(), },);
    // A custom template whose row carries no visibility (template-crud
    // allows null): the location-chat fallback, not the template, decides.
    await db.insertInto("chat_setup_templates",).values({
      id: "template-null-vis",
      slug: "null-vis",
      name: "Null Visibility",
      description: null,
      mode: "story",
      turn_strategy: "round_robin",
      world_id: null,
      gm_config: null,
      features: null,
      visibility: null,
    },).execute();
  },);

  afterAll(() => destroyTestDb(testDb,));

  test("null-visibility template still creates a public chat, idempotently", async () => {
    // Read back through the real query path, as resolveLocationTemplate does.
    const template = await getChatSetupTemplate(db, "template-null-vis",);
    expect(template,).not.toBeNull();
    await db.transaction().execute(async (tx,) => {
      await createLocationChat(
        tx,
        { locationId, worldId, name: "Chat Cavern", body: {}, fallbackUserId: ownerId, },
        template!,
      );

      // Retry for the same location: the public guard must match the chat
      // created above instead of minting a duplicate private one.
      await createLocationChat(
        tx,
        { locationId, worldId, name: "Chat Cavern", body: {}, fallbackUserId: ownerId, },
        template!,
      );
    },);

    const chats = await db
      .selectFrom("chats",)
      .select(["id", "visibility",],)
      .where("current_location_id", "=", locationId,)
      .execute();

    expect(chats.length,).toBe(1,);
    expect(chats[0]!.visibility,).toBe("public",);
  });
});
