// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Real-DB regressions for send-message attachment ownership + atomicity:
 * - unowned attachment → 403 before any message/link write or backoff reset;
 * - owned attachment → message, asset link, metadata, and backoff reset;
 * - mid-link failure → transaction rolls back the message and earlier links.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { AssetType, } from "../../db/enums-content";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, resetTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertAssets, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { type SendMessageParams, sendUserMessage, } from "./send-message";

const testConfig = {
  assistant: { enabled: false, },
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
  generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
} as unknown as Config;

const request = new Request("http://localhost/api/v1/chats/c/messages", { method: "POST", },);

describe("sendUserMessage attachment atomicity", () => {
  let db: Kysely<DB>;
  let sqlite: TestDb["sqlite"];
  const owner = uid();
  const other = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  beforeEach(async () => {
    resetTestDb(sqlite,);
    await insertUsers(db, "owner", "Owner", { id: owner, } as never,);
    await insertUsers(db, "other", "Other", { id: other, } as never,);
    await db
      .insertInto("actors",)
      .values([
        {
          id: owner,
          actor_type: "user",
          display_name: "Owner",
          user_id: owner,
          owner_id: owner,
          agent_type: "none",
          settings: "{}",
          row_version: 0,
          visibility: "private",
          import_spec: "{}",
        },
        {
          id: other,
          actor_type: "user",
          display_name: "Other",
          user_id: other,
          owner_id: other,
          agent_type: "none",
          settings: "{}",
          row_version: 0,
          visibility: "private",
          import_spec: "{}",
        },
      ],)
      .execute();
  },);

  async function seedChatAndBackoff(): Promise<string> {
    const chatId = uid();
    await insertChats(db, `Chat ${chatId}`, owner, { id: chatId, encryption_level: "none", },);
    await db
      .insertInto("proactive_messaging_config",)
      .values({
        id: uid(),
        chat_id: chatId,
        actor_id: owner,
        frequency: "normal",
        enabled: 1,
        backoff_count: 3,
        config_json: "{}",
      },)
      .execute();

    return chatId;
  }

  async function backoffCount(chatId: string,): Promise<number> {
    const row = await db
      .selectFrom("proactive_messaging_config",)
      .select("backoff_count",)
      .where("chat_id", "=", chatId,)
      .where("actor_id", "=", owner,)
      .executeTakeFirst();

    return row?.backoff_count ?? -1;
  }

  function send(
    chatId: string,
    content: string,
    attachments?: { assetId: string; label?: string }[],
  ): Promise<Response> {
    return sendUserMessage({
      database: db,
      config: testConfig,
      userId: owner,
      userRole: "user",
      chatId,
      body: { content, attachments, } as SendMessageParams["body"],
      request,
    },);
  }

  test("unowned attachment → 403 and no message, link, or backoff write", async () => {
    const chatId = await seedChatAndBackoff();
    const foreignAsset = uid();
    await insertAssets(db, other, "secret.png", "image/png", AssetType.Image, 10, "/tmp/secret.png", {
      id: foreignAsset,
    },);

    const response = await send(chatId, "hello", [{ assetId: foreignAsset, },],);

    expect(response.status,).toBe(403,);
    const body = (await response.json()) as { error?: string };
    expect(body.error,).toBe("forbidden",);

    expect(await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute(),).toEqual([],);
    expect(
      await db.selectFrom("asset_links",).select("asset_id",).where("entity_type", "=", "message",).execute(),
    ).toEqual([],);

    expect(await backoffCount(chatId,),).toBe(3,);
  });

  test("owned attachment → atomic message + link + metadata, then backoff reset", async () => {
    const chatId = await seedChatAndBackoff();
    const assetId = uid();
    await insertAssets(db, owner, "map.png", "image/png", AssetType.Image, 10, "/tmp/map.png", { id: assetId, },);

    const response = await send(chatId, "hello", [{ assetId, },],);

    expect(response.status,).toBe(201,);
    const created = (await response.json()) as { id: string };
    const row = await db
      .selectFrom("messages",)
      .select(["attachments",],)
      .where("id", "=", created.id,)
      .executeTakeFirst();

    expect(JSON.parse(row?.attachments ?? "[]",),).toMatchObject([{ assetId, order: 0, },],);
    const links = await db
      .selectFrom("asset_links",)
      .select("asset_id",)
      .where("entity_type", "=", "message",)
      .where("entity_id", "=", created.id,)
      .execute();

    expect(links.map((l,) => l.asset_id),).toEqual([assetId,],);
    expect(await backoffCount(chatId,),).toBe(0,);
  });

  test("mid-link failure rolls back the message and earlier attachment links", async () => {
    const chatId = await seedChatAndBackoff();
    const assetA = uid();
    const assetB = uid();
    for (const [id, name,] of [[assetA, "a.png",], [assetB, "b.png",],] as const) {
      await insertAssets(db, owner, name, "image/png", AssetType.Image, 10, `/tmp/${name}`, { id, },);
    }

    sqlite.exec(
      `CREATE TRIGGER fail_second_link BEFORE INSERT ON asset_links
       WHEN NEW.asset_id = '${assetB}'
       BEGIN SELECT RAISE(ABORT, 'injected link failure'); END;`,
    );

    try {
      await expect(send(chatId, "hello", [{ assetId: assetA, }, { assetId: assetB, },],),).rejects.toThrow();
    } finally {
      sqlite.exec("DROP TRIGGER IF EXISTS fail_second_link;",);
    }

    expect(await db.selectFrom("messages",).select("id",).where("chat_id", "=", chatId,).execute(),).toEqual([],);
    expect(
      await db.selectFrom("asset_links",).select("asset_id",).where("entity_type", "=", "message",).execute(),
    ).toEqual([],);

    expect(await backoffCount(chatId,),).toBe(3,);
  });
});
