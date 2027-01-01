// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Avatar asset ownership gate on PUT /api/actors/:actorId: avatarAssetId is
 * caller-supplied, so an unowned asset must be rejected before the actor row
 * changes.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { NsfwSection, } from "../../config/sections";
import { AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertAssets, insertUsers, } from "../../test-utils/insert-helpers";
import type { HandlerOpts, } from "./types";
import { updateRoutes, } from "./update";

const OWNER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const ACTOR = "33333333-3333-4333-8333-333333333333";

/** @returns Minimal config satisfying the character route options. */
function makeConfig(): Config {
  return { nsfw: new NsfwSection({},), } as unknown as Config;
}

/** @param db - test DB. @param userId - caller. @returns Mounted app. */
function mount(db: Kysely<DB>, userId: string,): Elysia {
  const app = new Elysia().derive(() => ({ userId, userRole: "user", }));
  return app.use(updateRoutes({ database: db, config: makeConfig(), } as HandlerOpts,),) as unknown as Elysia;
}

/** @param db - test DB. */
async function addActor(db: Kysely<DB>,): Promise<void> {
  await insertActors(db, "Avatar Actor", {
    id: ACTOR,
    user_id: OWNER,
    owner_id: OWNER,
    visibility: "private",
    settings: "{}",
    row_version: 0,
  } as never,);
}

describe("PUT /api/actors/:actorId — avatar asset ownership", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    await insertUsers(fixture.db, "owner", "Owner", { id: OWNER, } as never,);
    await insertUsers(fixture.db, "stranger", "Stranger", { id: STRANGER, } as never,);
    await addActor(fixture.db,);
  },);

  afterEach(() => {
    fixture.sqlite.close();
  },);

  test("sets avatarAssetId when the caller owns the asset", async () => {
    const asset = await insertAssets(
      fixture.db,
      OWNER,
      "avatar.png",
      "image/png",
      AssetType.Image,
      8,
      "/avatar.png",
    );

    const app = mount(fixture.db, OWNER,);
    const response = await app.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ contentVersion: 0, avatarAssetId: asset, },),
      },),
    );

    expect(response.status,).toBe(200,);
    const actor = await fixture.db
      .selectFrom("actors",)
      .select(["avatar_asset_id", "row_version",],)
      .where("id", "=", ACTOR,)
      .executeTakeFirst();

    expect(actor?.avatar_asset_id,).toBe(asset,);
    expect(actor?.row_version,).toBe(1,);
  });

  test("rejects an unowned avatarAssetId with 404 and leaves the actor unchanged", async () => {
    const foreign = await insertAssets(
      fixture.db,
      STRANGER,
      "foreign.png",
      "image/png",
      AssetType.Image,
      8,
      "/foreign.png",
    );

    const app = mount(fixture.db, OWNER,);
    const response = await app.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ contentVersion: 0, displayName: "Changed", avatarAssetId: foreign, },),
      },),
    );

    expect(response.status,).toBe(404,);
    const actor = await fixture.db
      .selectFrom("actors",)
      .select(["display_name", "avatar_asset_id", "row_version",],)
      .where("id", "=", ACTOR,)
      .executeTakeFirst();

    expect(actor?.display_name,).toBe("Avatar Actor",);
    expect(actor?.avatar_asset_id,).toBeNull();
    expect(actor?.row_version,).toBe(0,);
  });
});
