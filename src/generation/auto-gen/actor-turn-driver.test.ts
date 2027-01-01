// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Actor-level autonomous turn driver tests. */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { runAutonomousActorTurn, } from "./actor-turn-driver";

function testConfig(): Config {
  return {
    generation: {
      defaultProvider: "",
      providers: { openaiCompatible: [], },
    },
  } as unknown as Config;
}

describe("runAutonomousActorTurn", () => {
  let db: Kysely<DB>;
  const userId = "user-auto";
  const actorId = "actor-auto";
  const otherId = "actor-other";

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    await insertWorlds(db, userId, "World", { id: "world-auto", rpg_enabled: 1, } as never,);
    await insertLocations(db, "world-auto", "Camp", { id: "loc-auto", } as never,);
    await insertActors(db, "PlayerCharacter", { id: actorId, user_id: userId, actor_type: "character", } as never,);
    await insertActors(db, "Other", { id: otherId, user_id: null, actor_type: "character", } as never,);
    await insertChats(
      db,
      "Chat",
      userId,
      { id: "chat-auto", world_id: "world-auto", current_location_id: "loc-auto", } as never,
    );

    await insertChatParticipants(db, "chat-auto", actorId,);
    await insertChatParticipants(db, "chat-auto", otherId,);
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  test("runs for any participant actor (actor-level, not NPC-only)", async () => {
    const result = await runAutonomousActorTurn(db, testConfig(), {
      chatId: "chat-auto",
      actorId,
      userId,
      userMessage: "Act autonomously.",
    },);

    expect(result,).toEqual({ ok: true, reason: "generated", },);
  });

  test("rejects chat pause, non-participant and muted actor", async () => {
    await db.updateTable("chats",).set({ story_state: JSON.stringify({ isPaused: true, },), } as never,).where(
      "id",
      "=",
      "chat-auto",
    ).execute();

    const paused = await runAutonomousActorTurn(db, testConfig(), { chatId: "chat-auto", actorId, userId, },);
    expect(paused.ok,).toBe(false,);
    expect(paused.reason,).toBe("chat_paused",);
    await db.updateTable("chats",).set({ story_state: null, } as never,).where("id", "=", "chat-auto",).execute();
    const missing = await runAutonomousActorTurn(db, testConfig(), {
      chatId: "chat-auto",
      actorId: "nope",
      userId,
    },);

    expect(missing.ok,).toBe(false,);
    expect(missing.reason,).toBe("actor_not_participant",);

    await db.updateTable("chat_participants",)
      .set({ muted_until: "2099-01-01T00:00:00.000Z", },)
      .where("chat_id", "=", "chat-auto",)
      .where("actor_id", "=", actorId,)
      .execute();

    const muted = await runAutonomousActorTurn(db, testConfig(), {
      chatId: "chat-auto",
      actorId,
      userId,
    },);

    expect(muted.ok,).toBe(false,);
    expect(muted.reason,).toBe("actor_muted",);
  });
});
