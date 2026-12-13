/**
 * Actor Items Service tests
 *
 * Covers equip/unequip (slot conflict), carried weight + capacity
 * (STR-derived), equip-state query, and inter-actor transfer.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { EquipState, ItemCategory, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { useConsumableOutsideBattle, } from "../rpg/service/battles/items";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActorItems, insertActors, insertUsers, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { ActorItemsService, ENCUMBRANCE, slotForCategory, } from "./actor-items";

let db: Kysely<DB>;
let actorId: string;

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());

  const userId = uid();
  await insertUsers(
    db,
    `user-${userId}`,
    "Test User",
    { id: userId, role: "solo", status: "active", settings: "{}", } as never,
  );

  actorId = uid();
  await insertActors(
    db,
    "Utgard",
    {
      id: actorId,
      actor_type: "character",
      user_id: userId,
      owner_id: userId,
      agent_type: "ai",
      settings: "{}",
    } as never,
  );
},);

afterAll(async () => {
  await db.destroy();
},);

describe("ActorItemsService", () => {
  const svc = () => new ActorItemsService(db,);

  test("slotForCategory maps categories to equipment slots", () => {
    expect(slotForCategory("weapon",),).toBe("weapon",);
    expect(slotForCategory("armor",),).toBe("armor",);
    expect(slotForCategory("consumable",),).toBe("accessory",);
    expect(slotForCategory("book",),).toBe("accessory",);
    expect(slotForCategory("artifact",),).toBe("accessory",);
  });

  test("equip sets equipped state", async () => {
    await insertActorItems(db, actorId, "Longsword", "weapon", { weight: 3, },);
    const items = await db.selectFrom("actor_items",).where("name", "=", "Longsword",).selectAll().execute();
    const item = items[items.length - 1]!;

    const res = await svc().equip(actorId, item.id,);
    expect(res.ok,).toBe(true,);
    expect(res.itemId,).toBe(item.id,);

    const updated = await db
      .selectFrom("actor_items",)
      .select("equipped",)
      .where("id", "=", item.id,)
      .executeTakeFirst();

    expect(updated?.equipped,).toBe(EquipState.Equipped,);
  });

  test("equip rejects a second item in the same slot", async () => {
    // Reset equipped state — earlier tests in this shared-db file leave a
    // weapon equipped, which would conflict before this test's own pair.
    await db.updateTable("actor_items",).set({ equipped: EquipState.Unequipped, },)
      .where("equipped", "=", EquipState.Equipped,).execute();

    await insertActorItems(db, actorId, "Sword A", "weapon", { weight: 3, },);
    await insertActorItems(db, actorId, "Sword B", "weapon", { weight: 3, },);
    const weapons = await db.selectFrom("actor_items",).where("item_type", "=", "weapon",).selectAll().execute();
    const a = weapons[weapons.length - 2]!;
    const b = weapons[weapons.length - 1]!;

    await svc().equip(actorId, a.id,);
    await expect(svc().equip(actorId, b.id,),).rejects.toMatchObject({
      tag: "actor-item-slot-conflict",
    },);
  });

  test("concurrent equips for one slot: exactly one succeeds (BH3-02)", async () => {
    await db.updateTable("actor_items",).set({ equipped: EquipState.Unequipped, },)
      .where("equipped", "=", EquipState.Equipped,).execute();

    const aId = await insertActorItems(db, actorId, "Race Sword A", "weapon", { weight: 3, },);
    const bId = await insertActorItems(db, actorId, "Race Sword B", "weapon", { weight: 3, },);
    const svcInst = svc();
    const results = await Promise.allSettled([
      svcInst.equip(actorId, aId,),
      svcInst.equip(actorId, bId,),
    ],);

    const fulfilled = results.filter((r,) => r.status === "fulfilled");
    const rejected = results.filter((r,) => r.status === "rejected");
    expect(fulfilled.length,).toBe(1,);
    expect(rejected.length,).toBe(1,);
    expect((rejected[0] as PromiseRejectedResult).reason,).toMatchObject({
      tag: "actor-item-slot-conflict",
    },);

    const equipped = await svcInst.getEquipped(actorId,);
    expect(equipped.filter((r,) => r.item_type === "weapon").length,).toBe(1,);
  });

  test("equip rejects a different category mapping to the same slot", async () => {
    await db.updateTable("actor_items",).set({ equipped: EquipState.Unequipped, },)
      .where("equipped", "=", EquipState.Equipped,).execute();

    await insertActorItems(db, actorId, "Tinker Kit", "tool", { weight: 2, },);
    await insertActorItems(db, actorId, "Brass Charm", "misc", { weight: 1, },);
    const rows = await db.selectFrom("actor_items",)
      .where("name", "in", ["Tinker Kit", "Brass Charm",],).selectAll().execute();

    const tool = rows.find((r,) => r.item_type === "tool")!;
    const misc = rows.find((r,) => r.item_type === "misc")!;

    await svc().equip(actorId, tool.id,);
    // Both categories map to the "accessory" slot — the conflict must fire
    // even though the item_type values differ.
    await expect(svc().equip(actorId, misc.id,),).rejects.toMatchObject({
      tag: "actor-item-slot-conflict",
    },);
  });

  test("equip throws for unknown item", async () => {
    await expect(svc().equip(actorId, "missing",),).rejects.toMatchObject({
      tag: "actor-item-not-found",
    },);
  });

  test("unequip clears equipped state", async () => {
    await insertActorItems(db, actorId, "Shield", "armor", { weight: 5, },);
    const items = await db.selectFrom("actor_items",).where("name", "=", "Shield",).selectAll().execute();
    const item = items[items.length - 1]!;
    await svc().equip(actorId, item.id,);
    const res = await svc().unequip(actorId, item.id,);
    expect(res.ok,).toBe(true,);
    const updated = await db
      .selectFrom("actor_items",)
      .select("equipped",)
      .where("id", "=", item.id,)
      .executeTakeFirst();

    expect(updated?.equipped,).toBe(EquipState.Unequipped,);
  });

  test("getEquipped returns only equipped items", async () => {
    // Reset equipped state — earlier tests equip accessory-slot items and
    // the accessory slot is one-per-slot across categories now.
    await db.updateTable("actor_items",).set({ equipped: EquipState.Unequipped, },)
      .where("equipped", "=", EquipState.Equipped,).execute();

    await insertActorItems(db, actorId, "Leeks", "consumable", { weight: 1, },);
    const items = await db.selectFrom("actor_items",).where("name", "=", "Leeks",).selectAll().execute();
    const item = items[items.length - 1]!;
    const before = await svc().getEquipped(actorId,);
    expect(before.some(r => r.id === item.id),).toBe(false,);
    await svc().equip(actorId, item.id,);
    const after = await svc().getEquipped(actorId,);
    expect(after.some(r => r.id === item.id),).toBe(true,);
  });

  test("getCarryStatus reflects capacity + encumbrance", async () => {
    const status = await svc().getCarryStatus(actorId,);
    expect(status.capacity,).toBeGreaterThan(0,);
    expect(status.carried,).toBeGreaterThanOrEqual(0,);
    expect(typeof status.canCarry(0,),).toBe("boolean",);
    // Default STR 10 → capacity 50 + 10*10 = 150.
    expect(status.capacity,).toBe(150,);
  });

  test("carry status honors stored strength in actor settings", async () => {
    const strong = uid();
    const strongUser = uid();
    await insertUsers(
      db,
      `user-${strong}`,
      "Str",
      { id: strongUser, role: "solo", status: "active", settings: "{}", } as never,
    );

    await insertActors(
      db,
      "Strong",
      {
        id: strong,
        actor_type: "character",
        user_id: strongUser,
        owner_id: null,
        agent_type: "ai",
        settings: '{"strength":20}',
      } as never,
    );

    const status = await svc().getCarryStatus(strong,);
    expect(status.capacity,).toBe(250,);
  });

  test("transfer moves quantity between actors", async () => {
    const target = uid();
    const targetUser = uid();
    await insertUsers(
      db,
      `user-t${target}`,
      "T",
      { id: targetUser, role: "solo", status: "active", settings: "{}", } as never,
    );

    await insertActors(
      db,
      "Target",
      {
        id: target,
        actor_type: "character",
        user_id: targetUser,
        owner_id: null,
        agent_type: "ai",
        settings: "{}",
      } as never,
    );

    await insertActorItems(db, actorId, "Rations", "consumable", { quantity: 5, weight: 1, } as never,);
    const sourceItems = await db.selectFrom("actor_items",).where("name", "=", "Rations",).selectAll().execute();
    const source = sourceItems[sourceItems.length - 1]!;

    const res = await svc().transfer(actorId, target, source.id, 2,);
    expect(res.ok,).toBe(true,);
    expect(res.transferred,).toBe(2,);

    const srcAfter = await db.selectFrom("actor_items",).where("id", "=", source.id,).select("quantity",)
      .executeTakeFirst();

    expect(srcAfter?.quantity,).toBe(3,);

    const tgtAfter = await db
      .selectFrom("actor_items",)
      .where("actor_id", "=", target,)
      .where("name", "=", "Rations",)
      .select("quantity",)
      .executeTakeFirst();

    expect(tgtAfter?.quantity,).toBe(2,);
  });

  test("transfer onto heterogenous same-name stack creates a new row (BH3-07)", async () => {
    const target = uid();
    const targetUser = uid();
    await insertUsers(
      db,
      `user-ph${target}`,
      "PH",
      { id: targetUser, role: "solo", status: "active", settings: "{}", } as never,
    );

    await insertActors(
      db,
      "PH",
      {
        id: target,
        actor_type: "character",
        user_id: targetUser,
        owner_id: null,
        agent_type: "ai",
        settings: "{}",
      } as never,
    );

    const sourceId = await insertActorItems(
      db,
      actorId,
      "Relic",
      "artifact",
      { quantity: 4, weight: 2, value: 70, tags: "a", metadata: '{"tier":2}', } as never,
    );

    await insertActorItems(
      db,
      target,
      "Relic",
      "artifact",
      { quantity: 3, weight: 9, value: 1, tags: "b", metadata: '{"tier":1}', } as never,
    );

    await svc().transfer(actorId, target, sourceId, 2,);
    const rows = await db.selectFrom("actor_items",).where("actor_id", "=", target,).where("name", "=", "Relic",)
      .selectAll().execute();

    expect(rows.length,).toBe(2,);
    const moved = rows.find((r,) => r.quantity === 2)!;
    expect(moved.value,).toBe(70,);
    expect(moved.weight,).toBe(2,);
    expect(moved.metadata,).toBe('{"tier":2}',);
  });

  test("transfer onto identical stack still merges (BH3-07)", async () => {
    const target = uid();
    const targetUser = uid();
    await insertUsers(
      db,
      `user-pi${target}`,
      "PI",
      { id: targetUser, role: "solo", status: "active", settings: "{}", } as never,
    );

    await insertActors(
      db,
      "PI",
      {
        id: target,
        actor_type: "character",
        user_id: targetUser,
        owner_id: null,
        agent_type: "ai",
        settings: "{}",
      } as never,
    );

    const sourceId = await insertActorItems(
      db,
      actorId,
      "Relic Twin",
      "artifact",
      { quantity: 4, weight: 2, value: 70, tags: "a", metadata: '{"tier":2}', } as never,
    );

    await insertActorItems(
      db,
      target,
      "Relic Twin",
      "artifact",
      { quantity: 3, weight: 2, value: 70, tags: "a", metadata: '{"tier":2}', } as never,
    );

    await svc().transfer(actorId, target, sourceId, 2,);
    const rows = await db.selectFrom("actor_items",).where("actor_id", "=", target,).where("name", "=", "Relic Twin",)
      .selectAll().execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]!.quantity,).toBe(5,);
  });

  test("transfer refuses partial quantity beyond stock", async () => {
    const target = uid();
    const targetUser = uid();
    await insertUsers(
      db,
      `user-t2${target}`,
      "T2",
      { id: targetUser, role: "solo", status: "active", settings: "{}", } as never,
    );

    await insertActors(
      db,
      "T2",
      {
        id: target,
        actor_type: "character",
        user_id: targetUser,
        owner_id: null,
        agent_type: "ai",
        settings: "{}",
      } as never,
    );

    await insertActorItems(db, actorId, "Lump", "material", { quantity: 1, weight: 1, } as never,);
    const items = await db.selectFrom("actor_items",).where("name", "=", "Lump",).selectAll().execute();
    const item = items[items.length - 1]!;

    await expect(svc().transfer(actorId, target, item.id, 5,),).rejects.toMatchObject({
      tag: "actor-item-insufficient-quantity",
    },);
  });

  test("transfer with same source and target refuses", async () => {
    await insertActorItems(db, actorId, "Trinket", "misc", { quantity: 1, } as never,);
    const items = await db.selectFrom("actor_items",).where("name", "=", "Trinket",).selectAll().execute();
    const item = items[items.length - 1]!;
    await expect(svc().transfer(actorId, actorId, item.id, 1,),).rejects.toMatchObject({
      tag: "actor-item-self-transfer",
    },);
  });

  test("ENCUMBRANCE exposed", () => {
    expect(ENCUMBRANCE.Light,).toBe("light",);
    expect(ENCUMBRANCE.Medium,).toBe("medium",);
    expect(ENCUMBRANCE.Overloaded,).toBe("overloaded",);
  });

  test("outside-battle use applies the shared heal effect and CAS-consumes stock", async () => {
    await db.insertInto("character_stats",).values({
      actor_id: actorId,
      hp: 5,
      max_hp: 10,
      ac: 10,
    } as never,).execute();

    const healMeta = JSON.stringify({
      effects: [{ kind: "on_use", action: "heal", payload: { amount: 7, }, },],
    },);

    const itemId = await insertActorItems(db, actorId, "Field Patch", ItemCategory.Consumable, {
      quantity: 2,
      metadata: healMeta,
    },);

    const first = await useConsumableOutsideBattle({ database: db, }, { actorId, itemId, },);
    expect(first,).toMatchObject({ ok: true, itemId, healed: 5, hp: 10, quantity: 1, },);
    const stats = await db.selectFrom("character_stats",).select("hp",).where("actor_id", "=", actorId,)
      .executeTakeFirst();

    expect(stats?.hp,).toBe(10,);

    const foreign = await useConsumableOutsideBattle({ database: db, }, { actorId: uid(), itemId, },);
    expect(foreign,).toEqual({ ok: false, reason: "unusable", },);

    const second = await useConsumableOutsideBattle({ database: db, }, { actorId, itemId, },);
    expect(second,).toMatchObject({ ok: true, healed: 0, quantity: 0, },);
    const row = await db.selectFrom("actor_items",).select("quantity",).where("id", "=", itemId,).executeTakeFirst();
    expect(row,).toBeUndefined();

    const third = await useConsumableOutsideBattle({ database: db, }, { actorId, itemId, },);
    expect(third,).toEqual({ ok: false, reason: "unusable", },);
  });
});
