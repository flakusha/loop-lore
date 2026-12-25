// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Service-level tests for chat creation atomicity.
 *
 * A participant id that is not an actor violates the
 * `chat_participants.actor_id` foreign key. The error must propagate and the
 * whole creation must roll back — no half-created chat row may survive.
 *
 * Encryption tier: a new chat defaults to `standard`, which needs the server
 * master key; without it the creation is refused before any row is written.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { initSmk, SmkMissingError, } from "../../../crypto/smk";
import type { DB, } from "../../../db/schema";
import { createTestDb, } from "../../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../../test-utils/insert-helpers";
import { createChat, } from "./create";

const WITH_SMK = {
  serverEncryptionKey: "a".repeat(64,),
  required: false,
  compressThreshold: 128,
  compressAlgorithm: "gzip" as const,
};

const WITHOUT_SMK = { required: false, compressThreshold: 128, compressAlgorithm: "gzip" as const, };

// Every created chat needs the key (the default tier is `standard`).
beforeAll(async () => {
  await initSmk(WITH_SMK,);
},);

afterAll(async () => {
  await initSmk(WITHOUT_SMK,);
},);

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

describe("createChat encryption tier", () => {
  let db: Kysely<DB>;

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    await insertUsers(db, "tier-creator", "Tier Creator", { id: "user-tier", } as never,);
    await insertActors(
      db,
      "Tier Creator",
      { id: "user-tier", user_id: "user-tier", owner_id: "user-tier", } as never,
    );
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  async function tierOf(name: string,): Promise<string | undefined> {
    const row = await db
      .selectFrom("chats",)
      .select("encryption_level",)
      .where("name", "=", name,)
      .executeTakeFirst();

    return row?.encryption_level;
  }

  it("a chat without an explicit tier is created at the standard tier", async () => {
    await createChat(db, { name: "Default tier", createdBy: "user-tier", },);
    expect(await tierOf("Default tier",),).toBe("standard",);
  });

  it("an explicit none tier is stored as given", async () => {
    await createChat(db, { name: "Opt out", createdBy: "user-tier", encryptionLevel: "none", },);
    expect(await tierOf("Opt out",),).toBe("none",);
  });

  it("without the SMK the default tier is refused and no chat row is written", async () => {
    await initSmk(WITHOUT_SMK,);
    try {
      await expect(createChat(db, { name: "No key", createdBy: "user-tier", },),).rejects.toBeInstanceOf(
        SmkMissingError,
      );

      expect(await tierOf("No key",),).toBeUndefined();
    } finally {
      await initSmk(WITH_SMK,);
    }
  });

  it("without the SMK an explicit none tier is still created", async () => {
    await initSmk(WITHOUT_SMK,);
    try {
      await createChat(db, { name: "Opt out, no key", createdBy: "user-tier", encryptionLevel: "none", },);
      expect(await tierOf("Opt out, no key",),).toBe("none",);
    } finally {
      await initSmk(WITH_SMK,);
    }
  });
});
