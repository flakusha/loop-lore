// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/worlds/:worldId/items/generate-preview handler + route tests:
 * read-only deterministic preview, authZ parity with the persist route, and
 * preview-vs-persist parity for the same seed/body.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { handleGenerateItems, } from "./generate";
import { handleGenerateItemsPreview, storyItemGeneratePreviewRoutes, } from "./generate-preview";

describe("handleGenerateItemsPreview", () => {
  let db: Kysely<DB>;
  const owner = uid();
  const stranger = uid();
  let worldId: string;

  async function countItems() {
    const rows = await db.selectFrom("items",).selectAll().execute();
    return rows.length;
  }

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `user-${owner}`, "Preview Owner", { id: owner, } as never,);
    await insertUsers(db, `user-${stranger}`, "Preview Stranger", { id: stranger, } as never,);
    worldId = uid();
    await insertWorlds(db, owner, "Preview Route World", { id: worldId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("owner previews seeded items without writing to the items table", async () => {
    const before = await countItems();
    const res = await handleGenerateItemsPreview(db, worldId, owner, "user", {
      templateId: "item-iron-sword",
      seed: "preview-1",
    },);

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      items: { name: string; world_id: string; category: string; rarity: string }[];
    };

    expect(body.items.length,).toBe(1,);
    expect(body.items[0]!.world_id,).toBe(worldId,);
    expect(body.items[0]!.name,).toContain("Iron Sword",);
    expect(body.items[0]!.category,).toBe("weapon",);
    expect(await countItems(),).toBe(before,);
  });

  test("preview equals what the persist route creates for the same seed/body", async () => {
    const payload = { templateId: "item-health-potion", seed: "preview-parity", count: 2, };
    const preview = await handleGenerateItemsPreview(db, worldId, owner, "user", payload,);
    expect(preview.status,).toBe(200,);
    const previewed = await preview.json() as {
      items: {
        world_id: string;
        name: string;
        category: string;
        rarity: string;
        value: number;
        weight: number;
        name_conflict: boolean;
      }[];
    };

    const before = await countItems();
    const persisted = await handleGenerateItems(db, worldId, owner, "user", payload,);
    expect(persisted.status,).toBe(201,);
    const persistedBody = await persisted.json() as {
      items: {
        world_id: string;
        name: string;
        category: string;
        rarity: string;
        value: number;
        weight: number;
      }[];
    };

    expect(previewed.items.map(({ world_id, name, category, rarity, value, weight, },) => ({
      world_id,
      name,
      category,
      rarity,
      value,
      weight,
    })),).toEqual(
      persistedBody.items.map(({ world_id, name, category, rarity, value, weight, },) => ({
        world_id,
        name,
        category,
        rarity,
        value,
        weight,
      })),
    );

    expect(await countItems(),).toBe(before + previewed.items.length,);
  });

  test("flags name_conflict for an existing same-name item without renaming the preview", async () => {
    const payload = { templateId: "item-iron-sword", seed: "preview-conflict", };
    const first = await handleGenerateItemsPreview(db, worldId, owner, "user", payload,);
    expect(first.status,).toBe(200,);
    const firstBody = await first.json() as {
      items: { name: string; category: string; name_conflict: boolean }[];
    };

    expect(firstBody.items[0]!.name_conflict,).toBe(false,);

    const persisted = await handleGenerateItems(db, worldId, owner, "user", payload,);
    expect(persisted.status,).toBe(201,);

    const second = await handleGenerateItemsPreview(db, worldId, owner, "user", payload,);
    expect(second.status,).toBe(200,);
    const secondBody = await second.json() as {
      items: { name: string; category: string; name_conflict: boolean }[];
    };

    expect(secondBody.items[0]!.name,).toBe(firstBody.items[0]!.name,);
    expect(secondBody.items[0]!.name_conflict,).toBe(true,);
  });

  test("stranger, anonymous and missing world are both 404", async () => {
    const strangerRes = await handleGenerateItemsPreview(db, worldId, stranger, "user", { seed: "preview-x", },);
    expect(strangerRes.status,).toBe(404,);
    const anonymousRes = await handleGenerateItemsPreview(db, worldId, null, null, { seed: "preview-x", },);
    expect(anonymousRes.status,).toBe(404,);
    const missingRes = await handleGenerateItemsPreview(db, uid(), owner, "user", { seed: "preview-x", },);
    expect(missingRes.status,).toBe(404,);
  });

  test("admin may preview another user's world", async () => {
    const res = await handleGenerateItemsPreview(db, worldId, stranger, "admin", { seed: "preview-admin", },);
    expect(res.status,).toBe(200,);
  });

  test("invalid category, rarity and unknown template are 400", async () => {
    const badCategory = await handleGenerateItemsPreview(db, worldId, owner, "user", { category: "spaceship", },);
    expect(badCategory.status,).toBe(400,);
    const badRarity = await handleGenerateItemsPreview(db, worldId, owner, "user", { rarity: "mythic-plus", },);
    expect(badRarity.status,).toBe(400,);
    const badTemplate = await handleGenerateItemsPreview(db, worldId, owner, "user", {
      templateId: "no-such-template",
    },);

    expect(badTemplate.status,).toBe(400,);
  });

  test("HTTP route validates body (422) and enforces authZ (404)", async () => {
    const app = new Elysia({ name: "test-generate-preview-route", },)
      .derive({ as: "scoped", }, () => ({ userId: owner, userRole: "user", }),)
      .use(storyItemGeneratePreviewRoutes({ database: db, },),) as unknown as Elysia;

    const res = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/items/generate-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ templateId: "item-health-potion", seed: "preview-http", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { items: { name: string; name_conflict: boolean }[] };
    expect(body.items[0]!.name,).toContain("Health Potion",);
    expect(body.items[0]!.name_conflict,).toBe(false,);

    const invalid = await app.handle(
      new Request(`http://localhost/api/worlds/${worldId}/items/generate-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ count: 0, },),
      },),
    );

    expect(invalid.status,).toBe(422,);

    const deniedApp = new Elysia({ name: "test-generate-preview-route-denied", },)
      .derive({ as: "scoped", }, () => ({ userId: stranger, userRole: "user", }),)
      .use(storyItemGeneratePreviewRoutes({ database: db, },),) as unknown as Elysia;

    const denied = await deniedApp.handle(
      new Request(`http://localhost/api/worlds/${worldId}/items/generate-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ seed: "preview-http-denied", },),
      },),
    );

    expect(denied.status,).toBe(404,);
  });
});
