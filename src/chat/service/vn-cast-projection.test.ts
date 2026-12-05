// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Server VN cast projection: participant scoping, variants, graceful degradation. */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssets,
  insertCharacterAvatars,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { attachVnCast, } from "./vn-cast-projection";

const OWNER = "vn-owner";
const CHAT = "vn-chat";
const ARIA = "actor-aria";
const BAO = "actor-bao";
const OUTSIDER = "actor-outsider";
const NOW = "2024-01-01T00:00:00Z";

let handle: TestDb;
let db: Kysely<DB>;

beforeAll(async () => {
  handle = await createTestDb();
  db = handle.db;

  await insertUsers(db, "u-owner", "Owner", { id: OWNER, } as never,);
  for (
    const [id, filename,] of [
      ["base-aria", "base-aria.png",],
      ["base-bao", "base-bao.png",],
      ["happy-bao", "happy-bao.png",],
    ] as const
  ) {
    await insertAssets(db, OWNER, filename, "image/png", "image", 10, `/assets/${filename}`, { id, },);
  }

  await insertActors(db, "Owner", { id: OWNER, owner_id: OWNER, } as never,);
  await insertActors(db, "Aria", { id: ARIA, owner_id: OWNER, avatar_asset_id: "base-aria", } as never,);
  await insertActors(db, "Bao", { id: BAO, owner_id: OWNER, avatar_asset_id: "base-bao", } as never,);
  await insertActors(db, "Stranger", { id: OUTSIDER, owner_id: OWNER, } as never,);

  await insertChats(db, "VN cast chat", OWNER, { id: CHAT, } as never,);
  for (const actorId of [OWNER, ARIA, BAO,]) {
    await insertChatParticipants(db, CHAT, actorId,);
  }
},);

afterAll(async () => {
  await db.destroy();
  handle.sqlite.close();
},);

beforeEach(async () => {
  await db.deleteFrom("character_avatars",).execute();
  await db.updateTable("chats",)
    .set({ gm_config: JSON.stringify({ cast: [ARIA, BAO, OUTSIDER,], },), },)
    .where("id", "=", CHAT,)
    .execute();
},);

function messages(): Record<string, unknown>[] {
  return [
    { id: "m1", role: "assistant", actor_id: ARIA, },
    { id: "m2", role: "assistant", actor_id: BAO, },
  ];
}

describe("attachVnCast", () => {
  test("emits a participant cast with emotion variants and never a non-participant", async () => {
    await insertCharacterAvatars(db, BAO, "happy-bao", "happy expression", NOW, NOW, {
      tags: JSON.stringify({ emotion: "happy", },),
      sort_order: 1,
    },);

    const rows = messages();
    await attachVnCast({ database: db, chatId: CHAT, messages: rows, },);

    const expected = [
      { characterId: ARIA, name: "Aria", avatarAssetId: "base-aria", },
      {
        characterId: BAO,
        name: "Bao",
        avatarAssetId: "base-bao",
        emotionVariants: { happy: "happy-bao", },
      },
    ];

    expect(rows[0]?.cast,).toEqual(expected,);
    expect(rows[1]?.cast,).toBe(rows[0]?.cast,);
  });

  test("a cast member without avatar rows keeps its base avatar", async () => {
    const rows = messages();
    await attachVnCast({ database: db, chatId: CHAT, messages: rows, },);

    expect(rows[0]?.cast,).toEqual([
      { characterId: ARIA, name: "Aria", avatarAssetId: "base-aria", },
      { characterId: BAO, name: "Bao", avatarAssetId: "base-bao", },
    ],);
  });

  test("omits the cast field for an empty, absent or unreadable GM cast", async () => {
    for (const gmConfig of [null, "not json", JSON.stringify({ cast: [OUTSIDER,], },),]) {
      await db.updateTable("chats",).set({ gm_config: gmConfig, },).where("id", "=", CHAT,).execute();
      const rows = messages();
      rows[0]!.cast = "stale";
      await attachVnCast({ database: db, chatId: CHAT, messages: rows, },);

      expect("cast" in rows[0]!,).toBe(false,);
    }
  });
});
