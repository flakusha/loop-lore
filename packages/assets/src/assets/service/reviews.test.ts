// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the asset review service: writes against an unknown
 * asset id are null no-ops (no FK-doomed `asset_reviews` row), while
 * known-asset flag/decide flows create and update the review row.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AssetType, AssetVisibility, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertAssets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { uid, } from "../../../../../src/utils";
import { decideAsset, flagAsset, getAssetReview, } from "./reviews";

let db: Kysely<DB>;
let sqlite: Database;
let ownerId: string;
let actorId: string;

/** Insert a public image asset owned by `ownerId` and return its id. */
async function seedAsset(): Promise<string> {
  const assetId = uid();
  await insertAssets(db, ownerId, "cat.png", "image/png", AssetType.Image, 1024, "/cat.png", {
    id: assetId,
    visibility: AssetVisibility.Public,
    alt_text: null,
  },);

  return assetId;
}

/** Count every `asset_reviews` row (the table must stay empty for unknown assets). */
async function countReviews(): Promise<number> {
  const rows = await db.selectFrom("asset_reviews",).select("id",).execute();
  return rows.length;
}

beforeAll(async () => {
  ({ db, sqlite, } = await createTestDb());
  ownerId = uid();
  actorId = uid();
  await insertUsers(db, "review-owner", "Owner", { id: ownerId, } as never,);
  await insertUsers(db, "review-actor", "Reviewer", { id: actorId, } as never,);
},);

afterAll(async () => {
  await db.destroy();
  sqlite.close();
},);

beforeEach(async () => {
  await db.deleteFrom("asset_reviews",).execute();
},);

describe("unknown asset", () => {
  test("flagAsset returns null and writes no review row", async () => {
    const missingId = uid();

    const rec = await flagAsset({ database: db, assetId: missingId, actorId, reason: "spam", },);

    expect(rec,).toBeNull();
    expect(await countReviews(),).toBe(0,);
    expect(await getAssetReview(db, missingId,),).toBeNull();
  });

  test("decideAsset returns null and writes no review row", async () => {
    const missingId = uid();

    const rec = await decideAsset({ database: db, assetId: missingId, actorId, state: "approved", },);

    expect(rec,).toBeNull();
    expect(await countReviews(),).toBe(0,);
  });
});

describe("known asset", () => {
  test("flagAsset creates a flagged record and re-flagging updates the same row", async () => {
    const assetId = await seedAsset();

    const flagged = await flagAsset({ database: db, assetId, actorId, reason: "first", },);
    const reflagged = await flagAsset({ database: db, assetId, actorId, reason: "second", },);

    expect(flagged?.state,).toBe("flagged",);
    expect(flagged?.asset_id,).toBe(assetId,);
    expect(reflagged?.id,).toBe(flagged?.id,);
    expect(reflagged?.reason,).toBe("second",);
    expect(await countReviews(),).toBe(1,);
  });

  test("decideAsset creates a record without a prior flag, then updates it in place", async () => {
    const assetId = await seedAsset();

    const approved = await decideAsset({ database: db, assetId, actorId, state: "approved", },);
    const rejected = await decideAsset({ database: db, assetId, actorId, state: "rejected", reason: "nope", },);

    expect(approved?.state,).toBe("approved",);
    expect(rejected?.id,).toBe(approved?.id,);
    expect(rejected?.state,).toBe("rejected",);
    expect(rejected?.reason,).toBe("nope",);
    expect(await getAssetReview(db, assetId,),).toMatchObject({ id: approved?.id, state: "rejected", },);
    expect(await countReviews(),).toBe(1,);
  });
});
