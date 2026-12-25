// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * create_item tool — handler tests.
 *
 * Verifies the builtin item-creation wizard: inserts an items row world-scoped
 * with category/rarity/stackable validation and defaults; resolves world id
 * from explicit param or chat; rejects missing name and context; honours the
 * per-world item-generation approval mode (073) and the preview→confirmed
 * gate (DestructiveToolSpec.dryRun contract) required for every caller.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { itemCreationTool, previewItemCreation, } from "./create-item";

describe("create_item tool", () => {
  let db: Kysely<DB>;
  const userId = crypto.randomUUID();
  const actorId = crypto.randomUUID();
  const rivalUserId = crypto.randomUUID();

  beforeEach(async () => {
    const fresh = await createTestDb();
    db = fresh.db;
    // The tool only writes in auto_approve worlds; review_queue is the
    // 073 default and is covered by its own test below.
    await insertUsers(db, `owner-${userId}`, "Owner", { id: userId, } as never,);
    await insertWorlds(db, userId, "world-a", { id: "world-a", item_generation_approval: "auto_approve", } as never,);
    await insertWorlds(
      db,
      userId,
      "chat-world",
      { id: "chat-world", item_generation_approval: "auto_approve", } as never,
    );

    await insertWorlds(db, userId, "default", { id: "default", item_generation_approval: "auto_approve", } as never,);
    // A world owned by somebody else: the model must not be able to name it.
    await insertUsers(db, `rival-${userId}`, "Rival", { id: rivalUserId, } as never,);
    await insertWorlds(
      db,
      rivalUserId,
      "rival-world",
      { id: "rival-world", item_generation_approval: "auto_approve", } as never,
    );

    await insertActors(db, "Generator", { id: actorId, user_id: userId, } as never,);
  },);

  afterEach(async () => {
    await db?.destroy();
  },);

  test("previewItemCreation confirms only on explicit confirmed:true", async () => {
    expect(await previewItemCreation({ confirmed: true, },),).toEqual({ confirmed: true, },);
    expect(await previewItemCreation({},),).toEqual({ confirmed: false, },);
    expect(await previewItemCreation({ confirmed: "yes", },),).toEqual({ confirmed: false, },);
  });

  test("creates an item in the chat's world with defaults", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);
    const result = await itemCreationTool.handler(
      { name: "Iron Sword", description: "A reliable blade.", confirmed: true, },
      { db, actorId, chatId: "chat-1", },
    );

    expect(result.isError,).not.toBe(true,);
    expect(JSON.parse(result.content,),).toMatchObject({ ok: true, worldId: "world-a", },);

    const row = await db
      .selectFrom("items",)
      .selectAll()
      .where("name", "=", "Iron Sword",)
      .executeTakeFirstOrThrow();

    expect(row.world_id,).toBe("world-a",);
    expect(row.category,).toBe("other",);
    expect(row.rarity,).toBe("common",);
    expect(row.stackable,).toBe("unique",);
    expect(row.description,).toBe("A reliable blade.",);
    expect(row.approved_at,).not.toBeNull();
  });

  test("honors explicit category/rarity/stackable", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);
    const result = await itemCreationTool.handler(
      {
        name: "Potion",
        category: "consumable",
        rarity: "rare",
        stackable: "stackable",
        confirmed: true,
      },
      { db, actorId, chatId: "chat-1", },
    );

    expect(JSON.parse(result.content,),).toMatchObject({ ok: true, },);

    const row = await db
      .selectFrom("items",)
      .select(["category", "rarity", "stackable",],)
      .where("name", "=", "Potion",)
      .executeTakeFirstOrThrow();

    expect(row.category,).toBe("consumable",);
    expect(row.rarity,).toBe("rare",);
    expect(row.stackable,).toBe("stackable",);
  });

  test("falls back to defaults for invalid enum values", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);
    const result = await itemCreationTool.handler(
      {
        name: "Mystery",
        category: "not-a-category",
        rarity: "not-a-rarity",
        stackable: "not-a-state",
        confirmed: true,
      },
      { db, actorId, chatId: "chat-1", },
    );

    expect(JSON.parse(result.content,),).toMatchObject({ ok: true, },);

    const row = await db
      .selectFrom("items",)
      .select(["category", "rarity", "stackable",],)
      .where("name", "=", "Mystery",)
      .executeTakeFirstOrThrow();

    expect(row.category,).toBe("other",);
    expect(row.rarity,).toBe("common",);
    expect(row.stackable,).toBe("unique",);
  });

  test("resolves world from the generating chat", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "chat-world", } as never,);
    const result = await itemCreationTool.handler(
      { name: "Scroll", confirmed: true, },
      { db, actorId, chatId: "chat-1", },
    );

    expect(JSON.parse(result.content,),).toMatchObject({ ok: true, worldId: "chat-world", },);
  });

  test("rejects missing name", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);
    const result = await itemCreationTool.handler(
      { description: "no name", confirmed: true, },
      { db, actorId, chatId: "chat-1", },
    );

    expect(result.isError,).toBe(true,);
    expect(await db.selectFrom("items",).select("id",).execute(),).toHaveLength(0,);
  });

  test("rejects a description over the 1000-character cap", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);
    const result = await itemCreationTool.handler(
      { name: "Scroll", description: "x".repeat(1001,), confirmed: true, },
      { db, actorId, chatId: "chat-1", },
    );

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,).error,).toMatch(/1000/,);
    expect(await db.selectFrom("items",).select("id",).execute(),).toHaveLength(0,);

    const atCap = await itemCreationTool.handler(
      { name: "Scroll 1000", description: "y".repeat(1000,), confirmed: true, },
      { db, actorId, chatId: "chat-1", },
    );

    expect(atCap.isError,).not.toBe(true,);
  });

  test("declares the 1000-character description cap in its parameters", () => {
    const parameters = itemCreationTool.parameters as {
      properties: { description: { maxLength?: number; description?: string } };
    };

    expect(parameters.properties.description.maxLength,).toBe(1000,);
    expect(parameters.properties.description.description,).toMatch(/1000/,);
  });

  test("fails without execution context", async () => {
    const result = await itemCreationTool.handler({ name: "Scroll", confirmed: true, }, undefined,);
    expect(result.isError,).toBe(true,);
  });

  // ── BUG-llm-chosen-worldid-cross-world-write ───────────────
  //
  // `worldId` used to be a declared tool parameter that `resolveWorldId`
  // returned verbatim, so a model steered by a user could plant an item in any
  // world in the deployment. The parameter is gone from the schema and the
  // chat's own world is the only source; these two cases pin both halves.
  test("a model-supplied worldId cannot move the write into another world", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);

    const result = await itemCreationTool.handler(
      // `additionalProperties: false` is a hint to the model, not a filter:
      // the argument reaches the handler either way.
      { name: "Trojan Blade", worldId: "rival-world", confirmed: true, },
      { db, actorId, chatId: "chat-1", },
    );

    expect(JSON.parse(result.content,),).toMatchObject({ ok: true, worldId: "world-a", },);
    expect(await db.selectFrom("items",).select("world_id",).execute(),).toEqual([{ world_id: "world-a", },],);
  });

  test("a chat bound to a world the actor cannot access is refused", async () => {
    await insertChats(db, "Rival chat", userId, { id: "chat-1", world_id: "rival-world", } as never,);

    const result = await itemCreationTool.handler(
      { name: "Trojan Blade", confirmed: true, },
      { db, actorId, chatId: "chat-1", },
    );

    expect(result.isError,).toBe(true,);
    expect(await db.selectFrom("items",).select("id",).execute(),).toHaveLength(0,);
  });

  // ── 073: per-world item-generation approval ────────────────
  test("review_queue (the default) blocks the write with a typed error", async () => {
    // review_queue is the 073 column default: a world inserted without an
    // explicit mode must block creation.
    await insertWorlds(db, userId, "reviewed-world", { id: "reviewed-world", } as never,);
    await insertChats(db, "Reviewed chat", userId, { id: "chat-r", world_id: "reviewed-world", } as never,);

    const result = await itemCreationTool.handler(
      { name: "Reviewed Blade", confirmed: true, },
      { db, actorId, chatId: "chat-r", },
    );

    expect(result.isError,).not.toBe(true,);
    const payload = JSON.parse(result.content,) as { ok: boolean; pending: boolean; id: string };
    expect(payload.ok,).toBe(true,);
    expect(payload.pending,).toBe(true,);

    const row = await db.selectFrom("items",).selectAll().where("id", "=", payload.id,).executeTakeFirstOrThrow();
    expect(row.approved_at,).toBeNull();
  });

  test("auto_approve without confirmation previews and writes nothing", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);

    const result = await itemCreationTool.handler(
      { name: "Previewed Blade", description: "draft", },
      { db, actorId, chatId: "chat-1", },
    );

    expect(result.isError,).not.toBe(true,);
    const payload = JSON.parse(result.content,) as { requiresConfirmation: boolean; draft: { name: string } };
    expect(payload.requiresConfirmation,).toBe(true,);
    expect(payload.draft.name,).toBe("Previewed Blade",);
    expect(result.metadata,).toMatchObject({ requiresConfirmation: true, },);
    expect(await db.selectFrom("items",).select("id",).execute(),).toHaveLength(0,);
  });

  test("explicit confirmed:false still previews", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);

    const result = await itemCreationTool.handler(
      { name: "Unconfirmed Blade", confirmed: false, },
      { db, actorId, chatId: "chat-1", },
    );

    const payload = JSON.parse(result.content,) as { requiresConfirmation: boolean };
    expect(payload.requiresConfirmation,).toBe(true,);
    expect(await db.selectFrom("items",).select("id",).execute(),).toHaveLength(0,);
  });

  // ── assistant-only confirmation (callerRole seam) ──────────
  test("a user caller applies directly without confirmation", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);
    const result = await itemCreationTool.handler(
      { name: "User Blade", },
      { db, actorId, chatId: "chat-1", callerRole: "user", },
    );

    expect(result.isError,).not.toBe(true,);
    const payload = JSON.parse(result.content,) as { ok: boolean; pending: boolean };
    expect(payload.ok,).toBe(true,);
    expect(payload.pending,).toBe(false,);
    expect(await db.selectFrom("items",).select("id",).execute(),).toHaveLength(1,);
  });

  test("absent callerRole is treated as assistant (preview required)", async () => {
    await insertChats(db, "World chat", userId, { id: "chat-1", world_id: "world-a", } as never,);
    const result = await itemCreationTool.handler(
      { name: "Roleless Blade", },
      { db, actorId, chatId: "chat-1", },
    );

    const payload = JSON.parse(result.content,) as { requiresConfirmation: boolean };
    expect(payload.requiresConfirmation,).toBe(true,);
    expect(await db.selectFrom("items",).select("id",).execute(),).toHaveLength(0,);
  });
});
