// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN cast projection: gm_config.cast must resolve only to chat participants,
 * with avatar variants keyed by tags.emotion and a base-avatar fallback.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertAssets,
  insertCharacterAvatars,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../test-utils/insert-helpers";
import { attachVnCast, type VnCastEntry, } from "./vn-cast-projection";

const OWNER = "00000000-0000-4000-8000-000000000111";
const HERO = "00000000-0000-4000-8000-000000000112";
const OTHER = "00000000-0000-4000-8000-000000000113";
const STRANGER = "00000000-0000-4000-8000-000000000114";
const CHAT = "00000000-0000-4000-8000-000000000121";
const PLAIN_CHAT = "00000000-0000-4000-8000-000000000122";

let fixture: Awaited<ReturnType<typeof createTestDb>>;
let db: Kysely<DB>;

/** Seed an asset row; avatar/actor FKs point at it. */
async function asset(id: string,): Promise<void> {
  await insertAssets(db, OWNER, `${id}.png`, "image/png", "image", 1024, `/test/${id}.png`, { id, },);
}

beforeAll(async () => {
  fixture = await createTestDb();
  db = fixture.db;

  await insertUsers(db, "owner", "Owner", { id: OWNER as never, },);
  for (const id of ["asset-base", "asset-happy", "asset-calm", "asset-other-base", "asset-stranger",]) {
    await asset(id,);
  }

  await insertActors(db, "Owner", { id: OWNER as never, owner_id: OWNER, actor_type: "user", },);
  await insertActors(db, "Hero", { id: HERO as never, owner_id: OWNER, avatar_asset_id: "asset-base", },);
  await insertActors(db, "Sidekick", { id: OTHER as never, owner_id: OWNER, avatar_asset_id: "asset-other-base", },);
  await insertActors(db, "Stranger", { id: STRANGER as never, owner_id: OWNER, avatar_asset_id: "asset-stranger", },);

  await insertChats(db, "VN Chat", OWNER, {
    id: CHAT,
    gm_config: JSON.stringify({ cast: [HERO, STRANGER, OTHER,], },),
  },);

  await insertChats(db, "Plain Chat", OWNER, { id: PLAIN_CHAT, },);
  for (const id of [OWNER, HERO, OTHER,]) {
    await insertChatParticipants(db, CHAT, id,);
  }

  const now = new Date().toISOString();

  await insertCharacterAvatars(db, HERO, "asset-happy", "happy", now, now, {
    tags: JSON.stringify({ emotion: "happy", },),
    sort_order: 1,
  },);

  await insertCharacterAvatars(db, HERO, "asset-calm", "calm", now, now, {
    tags: JSON.stringify({ emotion: "calm", },),
    sort_order: 2,
  },);

  await insertCharacterAvatars(db, STRANGER, "asset-stranger", "secret", now, now, {
    tags: JSON.stringify({ emotion: "happy", },),
  },);
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

/** Project one synthetic message row and read its cast back. */
async function project(chatId: string,): Promise<VnCastEntry[] | undefined> {
  const messages: Record<string, unknown>[] = [{ id: "m1", },];
  await attachVnCast({ database: db, chatId, messages, },);
  return messages[0]!.cast as VnCastEntry[] | undefined;
}

describe("attachVnCast", () => {
  test("emits only participants and keys variants by tags.emotion", async () => {
    const cast = await project(CHAT,);
    expect(cast?.map((entry,) => entry.characterId),).toEqual([HERO, OTHER,],);
    expect(cast?.[0]?.name,).toBe("Hero",);
    expect(cast?.[0]?.emotionVariants,).toEqual({ happy: "asset-happy", calm: "asset-calm", },);
    expect(JSON.stringify(cast,),).not.toContain("asset-stranger",);
  });

  test("a cast member with no avatars degrades to the base avatar", async () => {
    const cast = await project(CHAT,);
    expect(cast?.[1],).toMatchObject({ characterId: OTHER, avatarAssetId: "asset-other-base", },);
    expect(cast?.[1]?.emotionVariants,).toBeUndefined();
  });

  test("missing or malformed gm_config leaves messages unchanged", async () => {
    expect(await project(PLAIN_CHAT,),).toBeUndefined();
    await db.updateTable("chats",).set({ gm_config: "{not json", },).where("id", "=", CHAT,).execute();
    expect(await project(CHAT,),).toBeUndefined();
  });
});
