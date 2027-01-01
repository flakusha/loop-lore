// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for routes/views/worlds-detail.ts#loadWorldDetailViewModel (split out
 * of worlds.ts): returns the world row for an existing id and null for an
 * unknown one — the null drives the detail page's empty state.
 */
import { beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { loadWorldDetailViewModel, } from "./view-models/world-detail";

describe("loadWorldDetailViewModel", () => {
  let db: Kysely<DB>;
  let ownerId: string;
  let worldId: string;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    ownerId = uid();
    await db
      .insertInto("users",)
      .values({
        id: ownerId,
        username: `wd-${ownerId}`,
        display_name: "Owner",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    worldId = await insertWorlds(db, ownerId, "Detail World", {
      id: uid(),
      description: "A world for the detail view model",
    } as never,);
  },);

  test("returns the world row for an existing id", async () => {
    const model = await loadWorldDetailViewModel(worldId, db,);
    expect(model,).not.toBeNull();
    expect(model.id,).toBe(worldId,);
    expect(model.name,).toBe("Detail World",);
    expect(model.description,).toBe("A world for the detail view model",);
  });

  test("returns null for an unknown id", async () => {
    expect(await loadWorldDetailViewModel(uid(), db,),).toBeNull();
  });
});
