// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage for `resolveReviewStatus` from `src/memory/extraction-store.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import { resolveReviewStatus, } from "./extraction-store";

describe("resolveReviewStatus", () => {
  let db: Kysely<DB>;
  let sqlite: { close(): void };

  beforeEach(async () => {
    const created = await createTestDb();
    db = created.db;
    sqlite = created.sqlite;
  },);

  afterEach(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("explicit reviewMode wins over user detailLevel", async () => {
    const basicId = crypto.randomUUID();
    await insertUsers(db, "review-basic", "Basic User", {
      id: basicId,
      settings: JSON.stringify({ detailLevel: "Basic", },),
    },);

    const immersionId = crypto.randomUUID();
    await insertUsers(db, "review-immersion", "Immersion User", {
      id: immersionId,
      settings: JSON.stringify({ detailLevel: "Immersion", },),
    },);

    expect(await resolveReviewStatus(db, { reviewMode: "auto", userId: basicId, },),).toBe("committed",);
    expect(await resolveReviewStatus(db, { reviewMode: "review", userId: immersionId, },),).toBe("pending",);
    expect(await resolveReviewStatus(db, { reviewMode: "review", },),).toBe("pending",);
  });

  test("Basic and Detailed detailLevels require review", async () => {
    for (const detailLevel of ["Basic", "Detailed",]) {
      const userId = crypto.randomUUID();
      await insertUsers(db, `review-${detailLevel}`, `Review ${detailLevel}`, {
        id: userId,
        settings: JSON.stringify({ detailLevel, },),
      },);

      expect(await resolveReviewStatus(db, { userId, },),).toBe("pending",);
    }
  });

  test("Immersion and unset detailLevel commit without review", async () => {
    const immersionId = crypto.randomUUID();
    await insertUsers(db, "commit-immersion", "Commit Immersion", {
      id: immersionId,
      settings: JSON.stringify({ detailLevel: "Immersion", },),
    },);

    const plainId = crypto.randomUUID();
    await insertUsers(db, "commit-plain", "Commit Plain", { id: plainId, },);

    expect(await resolveReviewStatus(db, { userId: immersionId, },),).toBe("committed",);
    expect(await resolveReviewStatus(db, { userId: plainId, },),).toBe("committed",);
  });

  test("no user id and unknown user ids commit without review", async () => {
    expect(await resolveReviewStatus(db, {},),).toBe("committed",);
    expect(await resolveReviewStatus(db, { userId: null, },),).toBe("committed",);
    expect(await resolveReviewStatus(db, { userId: crypto.randomUUID(), },),).toBe("committed",);
  });
});
