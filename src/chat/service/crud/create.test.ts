// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Service-level tests for chat creation atomicity.
 *
 * A participant id that is not an actor violates the
 * `chat_participants.actor_id` foreign key. The error must propagate and the
 * whole creation must roll back — no half-created chat row may survive.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { createTestDb, } from "../../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../../test-utils/insert-helpers";
import { createChat, } from "./create";

describe("createChat atomicity", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, "chat-creator", "Chat Creator", { id: "user-create", } as never,);
    await insertActors(
      db,
      "Chat Creator",
      { id: "user-create", user_id: "user-create", owner_id: "user-create", } as never,
    );

    await insertActors(
      db,
      "Alice",
      { id: "actor-alice", user_id: "user-create", owner_id: "user-create", } as never,
    );
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  /** Count the chats rows carrying the given name. */
  async function countChats(name: string,): Promise<number> {
    const rows = await db
      .selectFrom("chats",)
      .select("id",)
      .where("name", "=", name,)
      .execute();

    return rows.length;
  }

  /** Read the participant rows of the given chat. */
  async function participantsOf(chatId: string,): Promise<{ actor_id: string; role_in_chat: string }[]> {
    return await db
      .selectFrom("chat_participants",)
      .select(["actor_id", "role_in_chat",],)
      .where("chat_id", "=", chatId,)
      .execute();
  }

  it("a failing participant insert rolls the whole chat back", async () => {
    await expect(
      createChat(db, {
        name: "Doomed chat",
        createdBy: "user-create",
        participantIds: ["actor-alice", "actor-ghost",],
      },),
    ).rejects.toThrow();

    expect(await countChats("Doomed chat",),).toBe(0,);
  });

  it("the creator listed as participant is stored once, as owner", async () => {
    const chatId = await createChat(db, {
      name: "Self participant",
      createdBy: "user-create",
      participantIds: ["user-create", "user-create",],
    },);

    expect(await participantsOf(chatId,),).toEqual([
      { actor_id: "user-create", role_in_chat: "owner", },
    ],);
  });

  it("a repeated participant id yields a single participant row", async () => {
    const chatId = await createChat(db, {
      name: "Repeated participant",
      createdBy: "user-create",
      participantIds: ["actor-alice", "actor-alice",],
    },);

    const actors = (await participantsOf(chatId,)).map((row,) => row.actor_id);

    expect(actors.filter((id,) => id === "actor-alice"),).toHaveLength(1,);
  });
});
