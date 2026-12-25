// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for getActorInventory — world_items rows owned by an actor via
 * owner_actor_id, joined to their item definitions.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertItems,
  insertUsers,
  insertWorldItems,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { getActorInventory, } from "./actor-inventory";

describe("getActorInventory", () => {
  let db: Kysely<DB>;
  let owner: string;
  let worldId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    owner = uid();
    await insertUsers(db, `user-${owner}`, "Inventory Owner", { id: owner, } as never,);
    worldId = uid();
    await insertWorlds(db, owner, "Inventory World", { id: worldId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("lists an actor's owned world items with definition fields", async () => {
    const actorId = uid();
    const otherActorId = uid();
    await insertActors(db, "Quest Hero", { id: actorId, user_id: owner, owner_id: owner, } as never,);
    await insertActors(db, "Bystander", { id: otherActorId, } as never,);

    const ownedItemId = uid();
    const otherItemId = uid();
    await insertItems(db, worldId, "Quest Sword", "weapon", {
      id: ownedItemId,
      rarity: "rare",
      value: 50,
      weight: 3.5,
      properties: '{"bonus":2}',
    } as never,);

    await insertItems(db, worldId, "Loose Coin", "treasure", { id: otherItemId, } as never,);

    const worldItemId = uid();
    await insertWorldItems(db, worldId, ownedItemId, {
      id: worldItemId,
      owner_actor_id: actorId,
      quantity: 2,
      properties: '{"cursed":true}',
    } as never,);

    await insertWorldItems(db, worldId, otherItemId, { owner_actor_id: otherActorId, } as never,);

    const items = await getActorInventory({ db, }, actorId,);

    expect(items,).toHaveLength(1,);
    expect(items[0],).toEqual({
      worldItemId,
      itemId: ownedItemId,
      name: "Quest Sword",
      description: "",
      category: "weapon",
      rarity: "rare",
      quantity: 2,
      properties: { bonus: 2, cursed: true, },
      worldId,
      isActive: true,
      currentDurability: null,
      maxDurability: null,
      value: 50,
      weight: 3.5,
      visibility: "visible",
    },);
  });

  test("returns an empty list when the actor owns no world items", async () => {
    const actorId = uid();
    await insertActors(db, "Empty Pockets", { id: actorId, } as never,);

    expect(await getActorInventory({ db, }, actorId,),).toEqual([],);
  });
});
