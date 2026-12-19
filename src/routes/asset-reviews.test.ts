// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for asset reviews: the admin gate on the per-asset read and the
 * admin queue query sanitization.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { AssetType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertAssetReviews, insertAssets, insertUsers, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { assetReviewRoutes, } from "./asset-reviews";

const BASE = "http://localhost";
/** More flagged rows than the default page size, so a page-size change is visible. */
const FLAGGED_ROWS = 60;
const DEFAULT_PAGE = 50;
const REASON = "leak-me";

let db: Kysely<DB>;
let sqlite: Database;
let reviewerId: string;
let assetId: string;

function appAs(userId: string | null, userRole: string | null,): Elysia {
  return new Elysia({ name: "test-asset-reviews", },)
    .derive(() => ({ userId, userRole, }))
    .use(assetReviewRoutes({ database: db, }, "/api",),) as unknown as Elysia;
}

function handle(app: Elysia, path: string,): Promise<Response> {
  return (app as unknown as { handle: (r: Request,) => Promise<Response> }).handle(new Request(`${BASE}${path}`,),);
}

beforeAll(async () => {
  ({ db, sqlite, } = await createTestDb());
  const ownerId = uid();
  reviewerId = uid();
  await insertUsers(db, "review-owner", "Owner", { id: ownerId, },);
  await insertUsers(db, "review-admin", "Admin", { id: reviewerId, role: "admin", },);
  for (let i = 0; i < FLAGGED_ROWS; i += 1) {
    const id = uid();
    await insertAssets(db, ownerId, `flagged-${i}.png`, "image/png", AssetType.Image, 10, `/f${i}.png`, { id, },);
    await insertAssetReviews(db, id, { state: "flagged", reviewer_id: reviewerId, reason: REASON, },);
    if (i === 0) { assetId = id; }
  }

  const approvedId = uid();
  await insertAssets(db, ownerId, "approved.png", "image/png", AssetType.Image, 10, "/a.png", { id: approvedId, },);
  await insertAssetReviews(db, approvedId, { state: "approved", reviewer_id: reviewerId, reason: "ok", },);
},);

afterAll(async () => {
  await db.destroy();
  sqlite.close();
},);

describe("asset review read route", () => {
  test("anonymous read is refused and leaks no record", async () => {
    const res = await handle(appAs(null, null,), `/api/assets/${assetId}/review`,);
    expect(res.status,).toBe(401,);
    const text = await res.text();
    expect(text,).not.toContain(REASON,);
    expect(text,).not.toContain(reviewerId,);
  });

  test("non-admin read is refused and leaks no record", async () => {
    const res = await handle(appAs(uid(), "user",), `/api/assets/${assetId}/review`,);
    expect(res.status,).toBe(403,);
    const text = await res.text();
    expect(text,).not.toContain(REASON,);
    expect(text,).not.toContain(reviewerId,);
  });

  test("admin read returns the review record", async () => {
    const res = await handle(appAs(reviewerId, "admin",), `/api/assets/${assetId}/review`,);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      asset_id: string;
      state: string;
      reviewer_id: string | null;
      reason: string | null;
    };

    expect(body.asset_id,).toBe(assetId,);
    expect(body.state,).toBe("flagged",);
    expect(body.reviewer_id,).toBe(reviewerId,);
    expect(body.reason,).toBe(REASON,);
  });
});

describe("admin asset-review queue", () => {
  test("anonymous read is refused", async () => {
    const res = await handle(appAs(null, null,), "/api/admin/asset-reviews",);
    expect(res.status,).toBe(401,);
  });

  test("malformed limit and offset fall back to the default page", async () => {
    const app = appAs(reviewerId, "admin",);
    for (const query of ["?limit=2.5", "?limit=abc", "?limit=-1", "?offset=-1",]) {
      const res = await handle(app, `/api/admin/asset-reviews${query}`,);
      expect(res.status,).toBe(200,);
      const rows = await res.json() as unknown[];
      expect(rows,).toHaveLength(DEFAULT_PAGE,);
    }
  });

  test("unknown state filter is rejected", async () => {
    const res = await handle(appAs(reviewerId, "admin",), "/api/admin/asset-reviews?state=bogus",);
    expect(res.status,).toBe(400,);
  });

  test("known state filter is applied", async () => {
    const res = await handle(appAs(reviewerId, "admin",), "/api/admin/asset-reviews?state=approved",);
    expect(res.status,).toBe(200,);
    const rows = await res.json() as { state: string }[];
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.state,).toBe("approved",);
  });
});
