// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /item-list, /item-get, /inventory — assistant access to item definitions
 * and the items a character carries. `/item-update` lives in `./items-update`,
 * which also owns the `/item-update` argument parser; `/item-transfer`,
 * `/item-drop` and `/item-pickup` live in `./items-instance`.
 *
 * Item data is world-scoped and owner-scoped, so every command here runs
 * `checkWorldOwnership` from `src/routes/story-items/handlers.ts` before any
 * row is read. Reads go through `ItemsService` rather than raw SQL so the
 * definition/instance join stays in one place.
 */

import { checkWorldOwnership, } from "../../routes/story-items/handlers";
import { type ItemInstance, ItemsService, } from "../../story/items";
import { msg, sys, } from "./i18n/system-message";
import { parseItemUpdates, } from "./items-update";
import { type CommandResult, registerCommand, type SystemMessageParam, } from "./registry";

// `parseItemUpdates` moved to `./items-update`, the module that owns
// `/item-update`. It is re-exported here so existing importers keep working,
// and the import keeps `/item-update` registering before `/item-list`,
// `/item-get` and `/inventory` — the order the frozen command vectors expect.
export { parseItemUpdates, };
export const DENIED = msg("assistant.items.denied",);

registerCommand("item-list", async (args, ctx,): Promise<CommandResult> => {
  const worldId = args[0] ?? ctx.activeChat?.worldId;
  if (!worldId) {
    return sys("assistant.items.listUsage",);
  }

  const db = ctx.db;
  if (!db) { return sys("assistant.items.noDatabase",); }

  const owned = await checkWorldOwnership(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (!owned) {
    return sys("assistant.worlds.denied", { worldId, },);
  }

  const defs = await new ItemsService(db,).listDefinitions(worldId,);
  if (defs.length === 0) {
    return sys("assistant.items.noDefinitions", { worldId, },);
  }

  const list = defs.map((d,) =>
    msg("assistant.items.definitionRow", { name: d.name, category: d.category, rarity: d.rarity, id: d.id, },)
  );

  return sys("assistant.items.list", { count: defs.length, lines: list, }, {
    action: "item-list",
    actionPayload: { worldId, items: defs, },
  },);
}, { requiredRole: "member", capabilities: ["read-world",], },);

registerCommand("item-get", async (args, ctx,): Promise<CommandResult> => {
  const itemId = args[0];
  if (!itemId) {
    return sys("assistant.items.getUsage",);
  }

  const db = ctx.db;
  if (!db) { return sys("assistant.items.noDatabase",); }

  // Resolve the world before any item detail is selected. The chat's world wins
  // when it has one: an item belonging to some *other* world is then never even
  // identified by this query, rather than being identified and then rejected.
  // Outside a world-scoped chat the row's own `world_id` is the only place it is
  // recorded, so that is the fallback. Either way the projection is a single
  // column and ownership is checked before `getDefinition` below.
  const chatWorldId = ctx.activeChat?.worldId;
  const byId = db.selectFrom("items",).select("world_id",).where("id", "=", itemId,);
  const row = chatWorldId
    ? await byId.where("world_id", "=", chatWorldId,).executeTakeFirst()
    : await byId.executeTakeFirst();

  if (!row) {
    return sys("assistant.items.itemDenied", { id: itemId, },);
  }

  const owned = await checkWorldOwnership(db, row.world_id, ctx.userId ?? null, ctx.userRole ?? null,);
  if (!owned) {
    return sys("assistant.items.itemDenied", { id: itemId, },);
  }

  const items = new ItemsService(db,);
  const def = await items.getDefinition(itemId, row.world_id,);
  if (!def) {
    return sys("assistant.items.itemDenied", { id: itemId, },);
  }

  const instances = await db
    .selectFrom("world_items",)
    .select(["id", "location_id", "owner_actor_id", "quantity", "visibility",],)
    .where("world_id", "=", row.world_id,)
    .where("item_id", "=", itemId,)
    .execute();

  const instList: SystemMessageParam[] = instances.length === 0
    ? [msg("assistant.items.noInstances",),]
    : instances.map((i,) =>
      msg("assistant.items.instanceRow", {
        quantity: i.quantity,
        at: i.location_id ?? msg("assistant.items.atActor", { id: i.owner_actor_id ?? "", },),
        visibility: i.visibility,
        id: i.id,
      },)
    );

  return sys("assistant.items.detail", {
    lines: [
      msg("assistant.items.header", { name: def.name, id: def.id, },),
      msg("assistant.items.categoryLine", { category: def.category, rarity: def.rarity, },),
      msg("assistant.items.valueLine", { value: def.value, weight: def.weight, stackable: def.stackable, },),
      ...(def.description ? [msg("assistant.items.descriptionLine", { description: def.description, },),] : []),
      msg("assistant.items.instancesLine", { count: instances.length, lines: instList, },),
    ],
  }, { action: "item-get", actionPayload: { item: def, instances, }, },);
}, { requiredRole: "member", capabilities: ["read-world",], },);

registerCommand("inventory", async (args, ctx,): Promise<CommandResult> => {
  const charId = args[0] ?? ctx.currentCharacter?.id;
  if (!charId) {
    return sys("assistant.items.inventoryUsage",);
  }

  const worldId = ctx.activeChat?.worldId;
  if (!worldId) {
    return sys("assistant.items.inventoryNoWorld",);
  }

  const db = ctx.db;
  if (!db) { return sys("assistant.items.noDatabase",); }

  const owned = await checkWorldOwnership(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (!owned) {
    return sys("assistant.worlds.denied", { worldId, },);
  }

  const carried: ItemInstance[] = await new ItemsService(db,).getNpcInventory(charId, worldId,);
  if (carried.length === 0) {
    return sys("assistant.items.nothingCarried", { charId, },);
  }

  const list = carried.map((i,) =>
    msg("assistant.items.carriedRow", {
      quantity: i.quantity,
      name: i.name,
      category: i.category,
      rarity: i.rarity,
      id: i.itemId,
    },)
  );

  return sys("assistant.items.carried", { charId, count: carried.length, lines: list, }, {
    action: "inventory",
    actionPayload: { worldId, charId, items: carried, },
  },);
}, { requiredRole: "member", capabilities: ["read-world", "read-character",], },);
