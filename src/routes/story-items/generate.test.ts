// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/worlds/:worldId/items/generate handler + route tests:
 * world ownership authZ (404 for strangers/missing worlds), deterministic
 * generation against the built-in template set, and input validation.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { handleGenerateItems, storyItemGenerateRoutes, } from "./generate";

describe("handleGenerateItems", () => {
  let db: Kysely<DB>;
  const owner = uid();
  const stranger = uid();
  let worldId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `user-${owner}`, "Gen Owner", { id: owner, } as never,);
    await insertUsers(db, `user-${stranger}`, "Gen Stranger", { id: stranger, } as never,);
    worldId = uid();
    await insertWorlds(db, owner, "Generation Route World", { id: worldId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("owner generates a definition from a seeded template", async () => {
    const res = await handleGenerateItems(db, worldId, owner, "user", {
      templateId: "item-iron-sword",
      seed: "route-1",
    },);

    expect(res.status,).toBe(201,);
    const body = await res.json() as { items: { id: string; world_id: string; name: string; category: string }[] };
    expect(body.items.length,).toBe(1,);
    expect(body.items[0]!.world_id,).toBe(worldId,);
    expect(body.items[0]!.name,).toContain("Iron Sword",);
    expect(body.items[0]!.category,).toBe("weapon",);
  });

  test("same seed reproduces the same persisted row", async () => {
    const first = await handleGenerateItems(db, worldId, owner, "user", { seed: "route-repeat", count: 2, },);
    expect(first.status,).toBe(201,);
    const firstBody = await first.json() as { items: { id: string }[] };
    const second = await handleGenerateItems(db, worldId, owner, "user", { seed: "route-repeat", count: 2, },);
    expect(second.status,).toBe(201,);
    const secondBody = await second.json() as { items: { id: string }[] };
    expect(secondBody.items.map((i,) => i.id),).toEqual(firstBody.items.map((i,) => i.id),);
  });

  test("batch generation creates the requested number of definitions", async () => {
    const res = await handleGenerateItems(db, worldId, owner, "user", { seed: "route-batch", count: 3, },);
    expect(res.status,).toBe(201,);
    const body = await res.json() as { items: unknown[] };
    expect(body.items.length,).toBe(3,);
  });

  test("stranger and missing world are both 404 (authZ denial, no existence leak)", async () => {
    const denied = await handleGenerateItems(db, worldId, stranger, "user", { seed: "route-1", },);
    expect(denied.status,).toBe(404,);
    const missing = await handleGenerateItems(db, uid(), owner, "user", { seed: "route-1", },);
    expect(missing.status,).toBe(404,);
    const anonymous = await handleGenerateItems(db, worldId, null, null, { seed: "route-1", },);
    expect(anonymous.status,).toBe(404,);
  });

  test("admin may generate in another user's world", async () => {
    const res = await handleGenerateItems(db, worldId, stranger, "admin", { seed: "route-admin", },);
    expect(res.status,).toBe(201,);
  });

  test("invalid category/rarity and unknown template are 400", async () => {
    const badCategory = await handleGenerateItems(db, worldId, owner, "user", { category: "spaceship", },);
    expect(badCategory.status,).toBe(400,);
    const badRarity = await handleGenerateItems(db, worldId, owner, "user", { rarity: "mythic-plus", },);
    expect(badRarity.status,).toBe(400,);
    const badTemplate = await handleGenerateItems(db, worldId, owner, "user", { templateId: "no-such-template", },);
    expect(badTemplate.status,).toBe(400,);
  });

  test("HTTP route is wired under /api/worlds/:worldId/items/generate", async () => {
    const app = new Elysia({ name: "test-generate-route", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(storyItemGenerateRoutes({ database: db, },),) as unknown as Elysia;

    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/items/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ templateId: "item-health-potion", seed: "route-http", },),
      },),
    );

    expect(res.status,).toBe(201,);
    const body = await res.json() as { items: { name: string }[] };
    expect(body.items[0]!.name,).toContain("Health Potion",);

    const deniedApp = new Elysia({ name: "test-generate-route-denied", },)
      .derive({ as: "scoped", }, () => ({ userId: stranger, userRole: "user", }),)
      .use(storyItemGenerateRoutes({ database: db, },),) as unknown as Elysia;

    const denied = await deniedApp.handle(
      new Request(`http://localhost/api/worlds/${worldId}/items/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ seed: "route-http-denied", },),
      },),
    );

    expect(denied.status,).toBe(404,);
  });
});
