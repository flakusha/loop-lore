// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pins the battle pointer contract: the helper only emits
 * `{ battle: { id, v: 1 } }` for a non-empty id, the command insert persists
 * it, and the messages list passthrough carries it to readers (the egui
 * client relies on that undeclared extra field).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { initSmk, } from "../../crypto/smk";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { insertCommandSystemMessage, } from "./command-context";
import { battleMessageMetadata, } from "./command-shared";
import { readRoutes, } from "./read";

const testConfig = {
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
} as unknown as Config;

describe("battleMessageMetadata", () => {
  test("points at a non-empty battle id with the v1 schema", () => {
    expect(battleMessageMetadata({ battleId: "battle-1", over: true, },),).toEqual({
      battle: { id: "battle-1", v: 1, },
    },);
  });

  test("stays absent without a usable battle id", () => {
    expect(battleMessageMetadata(undefined,),).toBeUndefined();
    expect(battleMessageMetadata(null,),).toBeUndefined();
    expect(battleMessageMetadata({},),).toBeUndefined();
    expect(battleMessageMetadata({ battleId: "", },),).toBeUndefined();
    expect(battleMessageMetadata({ battleId: 42, },),).toBeUndefined();
  });
});

describe("battle pointer on the messages list", () => {
  let db: Kysely<DB>;
  let chatId: string;
  let owner: string;
  let actorId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    // Other suites share the process: run this one with encryption disarmed.
    await initSmk({ required: false, compressThreshold: 1024, compressAlgorithm: "gzip", },);
    ({ db, } = await createTestDb());
    owner = uid();
    actorId = uid();
    await insertUsers(db, "battle-meta-owner", "Owner", { id: owner, } as never,);
    await insertActors(db, "BattleMeta", { id: actorId, user_id: owner, } as never,);
    chatId = await insertChats(db, "Battle metadata chat", owner, { id: uid(), } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("list carries the pointer for battle rows and null for plain rows", async () => {
    await insertCommandSystemMessage(
      db,
      testConfig,
      chatId,
      actorId,
      "**Battle started!**",
      false,
      battleMessageMetadata({ battleId: "battle-9", },),
    );

    await insertCommandSystemMessage(
      db,
      testConfig,
      chatId,
      actorId,
      "**Battle:** no active encounter in this chat.",
    );

    const app = new Elysia({ name: "test-battle-metadata", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(readRoutes({ database: db, config: testConfig, },),) as unknown as Elysia;

    const res = await app.handle(new Request(`http://localhost/api/chats/${chatId}/messages`,),);
    expect(res.status,).toBe(200,);
    const parsed = (await res.json()) as {
      data: { content: string; metadata: string | null }[];
    };

    const battleRow = parsed.data.find((row,) => row.content.startsWith("**Battle started!",));
    const plainRow = parsed.data.find((row,) => row.content.startsWith("**Battle:** no active",));
    expect(battleRow?.metadata,).toBe(JSON.stringify({ battle: { id: "battle-9", v: 1, }, },),);
    expect(plainRow?.metadata,).toBeNull();
  });
});
