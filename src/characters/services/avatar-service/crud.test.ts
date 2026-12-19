// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Avatar write-path atomicity: the row, the primary-flag reset and the
 * gallery link land together or not at all.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AssetType, } from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import { insertActors, insertAssets, insertUsers, } from "../../../test-utils/insert-helpers";
import { createAvatar, } from "./crud";

let handle: TestDb;
let db: Kysely<DB>;
let ownerId: string;
let actorId: string;
let assetId: string;

beforeAll(async () => {
  handle = await createTestDb();
  db = handle.db;
  ownerId = await insertUsers(db, "avatar-crud-owner", "Avatar Crud Owner",);
  actorId = await insertActors(db, "Avatar Subject", { owner_id: ownerId, },);
  assetId = await insertAssets(db, ownerId, "avatar.png", "image/png", AssetType.Image, 4, "/tmp/avatar.png",);
},);

afterAll(async () => {
  await destroyTestDb(handle,);
},);

describe("avatar crud atomicity", () => {
  test("a failed create leaves no avatar row and no gallery link", async () => {
    const missing = "00000000-0000-4000-a000-000000000000";

    await expect(
      createAvatar(db, { actorId, assetId: missing, label: "broken", },),
    ).rejects.toThrow();

    expect(await db.selectFrom("character_avatars",).selectAll().execute(),).toHaveLength(0,);
    expect(await db.selectFrom("asset_links",).selectAll().execute(),).toHaveLength(0,);
  });

  test("a successful create stores the row and the gallery link together", async () => {
    const id = await createAvatar(db, { actorId, assetId, label: "base", isPrimary: true, },);

    const rows = await db.selectFrom("character_avatars",).selectAll().where("id", "=", id,).execute();
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.is_primary,).toBe(1,);

    const links = await db
      .selectFrom("asset_links",)
      .selectAll()
      .where("entity_type", "=", "actor",)
      .where("entity_id", "=", actorId,)
      .execute();

    expect(links,).toHaveLength(1,);
  });

  test("concurrent primary creates leave exactly one primary avatar", async () => {
    const ids = await Promise.all([
      createAvatar(db, { actorId, assetId, label: "race-a", isPrimary: true, },),
      createAvatar(db, { actorId, assetId, label: "race-b", isPrimary: true, },),
    ],);

    const rows = await db
      .selectFrom("character_avatars",)
      .select(["id", "is_primary",],)
      .where("actor_id", "=", actorId,)
      .execute();

    const primaries = rows.filter((row,) => row.is_primary === 1);

    expect(primaries,).toHaveLength(1,);
    expect(ids,).toContain(primaries[0]?.id as string,);
  });
});
