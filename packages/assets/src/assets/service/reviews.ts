// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../../../../src/db/schema";
import { getChildLogger, } from "../../../../../src/logger";
import { uid, } from "../../../../../src/utils";

const logger = getChildLogger("asset-reviews",);

export type ReviewState = "none" | "flagged" | "approved" | "rejected";

export interface AssetReviewRecord {
  id: string;
  asset_id: string;
  state: ReviewState;
  reviewer_id: string | null;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

export async function getAssetReview(database: Kysely<DB>, assetId: string,): Promise<AssetReviewRecord | null> {
  const row = await database.selectFrom("asset_reviews",).selectAll().where("asset_id", "=", assetId,)
    .executeTakeFirst();

  return (row as AssetReviewRecord | undefined) ?? null;
}

export async function flagAsset(
  { database, assetId, actorId, reason, }: { database: Kysely<DB>; assetId: string; actorId: string; reason?: string },
): Promise<AssetReviewRecord> {
  const existing = await getAssetReview(database, assetId,);
  if (existing) {
    await database.updateTable("asset_reviews",).set({
      state: "flagged",
      reviewer_id: actorId,
      reason: reason ?? null,
      updated_at: new Date().toISOString(),
    },).where("asset_id", "=", assetId,).execute();
  } else {
    const id = uid();
    await database.insertInto("asset_reviews",).values({
      id,
      asset_id: assetId,
      state: "flagged",
      reviewer_id: actorId,
      reason: reason ?? null,
    },).execute();
  }

  const rec = await getAssetReview(database, assetId,);
  logger?.info("asset review flagged", { assetId, actorId, state: "flagged", },);
  return rec!;
}

export async function decideAsset(
  { database, assetId, actorId, state, reason, }: {
    database: Kysely<DB>;
    assetId: string;
    actorId: string;
    state: "approved" | "rejected";
    reason?: string;
  },
): Promise<AssetReviewRecord | null> {
  const existing = await getAssetReview(database, assetId,);
  if (existing) {
    await database.updateTable("asset_reviews",).set({
      state,
      reviewer_id: actorId,
      reason: reason ?? null,
      updated_at: new Date().toISOString(),
    },).where("asset_id", "=", assetId,).execute();
  } else {
    const id = uid();
    await database.insertInto("asset_reviews",).values({
      id,
      asset_id: assetId,
      state,
      reviewer_id: actorId,
      reason: reason ?? null,
    },).execute();
  }

  const rec = await getAssetReview(database, assetId,);
  logger?.info("asset review decided", { assetId, actorId, state, },);
  return rec;
}

export async function listFlaggedAssets(
  { database, state, limit = 50, offset = 0, }: {
    database: Kysely<DB>;
    state?: ReviewState;
    limit?: number;
    offset?: number;
  },
): Promise<AssetReviewRecord[]> {
  let q = database.selectFrom("asset_reviews",).selectAll();
  if (state) { q = q.where("state", "=", state,); }
  return (await q.orderBy("created_at", "asc",).limit(limit,).offset(offset,).execute()) as AssetReviewRecord[];
}
