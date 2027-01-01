// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression: WIRE-characters-create-avatar-linking-missing.
 * Ensures `createRoutes` calls `linkAsset` after actor insert when
 * `assetId` is provided in the request body.
 *
 * Requires `--isolate` so `mock.module` can rebind the asset link service
 * before `createRoutes` is loaded.
 */
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { NsfwSection, } from "../../config/sections";
import { AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertAssets, insertUsers, } from "../../test-utils/insert-helpers";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";

import * as realLinks from "../../assets/service/links";
import { createRoutes, } from "./create";

/** NSFW fixture matching src/routes/nsfw/*.test.ts. */
function makeConfig(): Config {
  return { nsfw: new NsfwSection({},), } as unknown as Config;
}

interface LinkAssetCall {
  database: unknown;
  assetId: string;
  link: { entityType: string; entityId: string; label: string | null };
}

const linkAssetCalls: LinkAssetCall[] = [];
if (ISOLATED) {
  mock.module("../../assets/service/links", () => {
    const linkAssetMock = async (opts: LinkAssetCall,) => {
      linkAssetCalls.push(opts,);
    };

    return {
      ...realLinks,
      linkAsset: linkAssetMock,
      unlinkAsset: async () => {},
      getAssetLinks: async () => [],
    };
  },);
}

/**
 * @param db
 * @param userId
 */
function makeApp(db: Kysely<DB>, userId: string,): Elysia {
  const app = new Elysia({ name: "test-create", },);
  app.derive(() => ({ userId, userRole: "user", }));
  return app.use(createRoutes({ database: db, config: makeConfig(), }, "/api",),) as unknown as Elysia;
}

// The `mock.module` above only registers under ISOLATED, so these assertions
// are only meaningful there. Skip rather than fail when it is absent.
describeOrSkip("createRoutes avatar asset linking", () => {
  let testEnv: Awaited<ReturnType<typeof createTestDb>>;
  let app: Elysia;
  const USER = "00000000-0000-4000-8000-000000000001";
  const STRANGER = "00000000-0000-4000-8000-000000000002";
  const ASSET = "00000000-0000-4000-8000-000000000099";
  const FOREIGN_ASSET = "00000000-0000-4000-8000-000000000098";

  beforeEach(async () => {
    testEnv = await createTestDb();
    await insertUsers(testEnv.db, "tester", "Test User", { id: USER as never, },);
    await insertUsers(testEnv.db, "stranger", "Stranger", { id: STRANGER as never, },);
    await insertAssets(testEnv.db, USER, "avatar.png", "image/png", AssetType.Image, 8, "/avatar.png", { id: ASSET, },);
    await insertAssets(
      testEnv.db,
      STRANGER,
      "foreign.png",
      "image/png",
      AssetType.Image,
      8,
      "/foreign.png",
      { id: FOREIGN_ASSET, },
    );

    linkAssetCalls.length = 0;
    app = makeApp(testEnv.db, USER,);
  },);

  afterEach(() => {
    testEnv.sqlite.close();
  },);

  test("links asset to actor when assetId is provided", async () => {
    const res = await app.handle(
      new Request("http://test/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          displayName: "TestChar",
          assetId: ASSET,
        },),
      },),
    );

    expect(res.status,).toBe(201,);
    expect(linkAssetCalls,).toHaveLength(1,);
    expect(linkAssetCalls[0]?.assetId,).toBe(ASSET,);
    expect(linkAssetCalls[0]?.link.entityType,).toBe("actor",);
    expect(linkAssetCalls[0]?.link.entityId,).toBeDefined();
    expect(linkAssetCalls[0]?.link.label,).toBe("avatar",);
  });

  test("rejects an unowned assetId with 404 and writes no actor", async () => {
    const res = await app.handle(
      new Request("http://test/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          displayName: "ForeignAvatar",
          assetId: FOREIGN_ASSET,
        },),
      },),
    );

    expect(res.status,).toBe(404,);
    expect(linkAssetCalls,).toHaveLength(0,);
    const row = await testEnv.db
      .selectFrom("actors",)
      .select((eb,) => eb.fn.countAll().as("n",))
      .executeTakeFirstOrThrow();

    expect(Number(row.n,),).toBe(0,);
  });

  test("does NOT call linkAsset when assetId is omitted", async () => {
    const res = await app.handle(
      new Request("http://test/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ displayName: "NoAvatar", },),
      },),
    );

    expect(res.status,).toBe(201,);
    expect(linkAssetCalls,).toHaveLength(0,);
  });

  test("persists personality/scenario/welcomeMessage/tags/agentRole (BUG-character-create-silently-drops)", async () => {
    const res = await app.handle(
      new Request("http://test/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          displayName: "DetailsChar",
          personality: "witty, loyal",
          appearance: "Tall figure with a scarred cheek",
          defaultOutfit: "travel-gear",
          outfits: JSON.stringify([{ id: "travel-gear", name: "Travel Gear", descriptor: "Sturdy clothes", },],),
          scenario: "in a tavern",
          welcomeMessage: "Hello traveller!",
          tags: "fantasy, elf, mentor",
          agentRole: "guide",
        },),
      },),
    );

    const { id, } = (await res.json()) as { id: string };

    const row = await testEnv.db
      .selectFrom("actors",)
      .select([
        "personality",
        "appearance",
        "default_outfit",
        "outfits",
        "scenario",
        "welcome_message",
        "settings",
        "agent_role",
      ],)
      .where("id", "=", id,)
      .executeTakeFirst();

    expect(row?.personality,).toBe("witty, loyal",);
    expect(row?.appearance,).toBe("Tall figure with a scarred cheek",);
    expect(row?.default_outfit,).toBe("travel-gear",);
    expect(row?.outfits,).toBe(
      JSON.stringify([{ id: "travel-gear", name: "Travel Gear", descriptor: "Sturdy clothes", },],),
    );

    expect(row?.scenario,).toBe("in a tavern",);
    expect(row?.welcome_message,).toBe("Hello traveller!",);
    expect(row?.agent_role,).toBe("guide",);
    // tags are parsed into settings JSON {tags: [...]}
    const settings = JSON.parse(row?.settings ?? "{}",) as { tags?: string[] };
    expect(settings.tags,).toEqual(["fantasy", "elf", "mentor",],);
  });

  test("viewer role gets 403 and writes no actor row", async () => {
    const countRows = async (): Promise<number> => {
      const row = await testEnv.db.selectFrom("actors",).select((eb,) => eb.fn.countAll().as("n",))
        .executeTakeFirstOrThrow();

      return Number(row.n,);
    };

    const before = await countRows();

    const denied = new Elysia({ name: "test-create-denied", },);
    denied.derive(() => ({ userId: USER, userRole: "viewer", }));
    const deniedApp = denied.use(
      createRoutes({ database: testEnv.db, config: makeConfig(), }, "/api",),
    ) as unknown as Elysia;

    const res = await deniedApp.handle(
      new Request("http://test/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ displayName: "Denied", },),
      },),
    );

    expect(res.status,).toBe(403,);
    const body = await res.json() as { error?: string };
    expect(body.error,).toBe("Forbidden",);
    expect(await countRows(),).toBe(before,);
  });
},);
