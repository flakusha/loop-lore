// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { toItemInstance, WORLD_ITEM_INSTANCE_SELECT, } from "./inventory-shared";

describe("inventory-shared", () => {
  test("select includes world+item identity columns", () => {
    expect(WORLD_ITEM_INSTANCE_SELECT[0],).toBe("world_items.id as world_item_id",);
    expect(WORLD_ITEM_INSTANCE_SELECT.includes("items.name" as never,),).toBe(true,);
  });

  test("toItemInstance maps row and merges properties", () => {
    const out = toItemInstance({
      world_item_id: "wi-1",
      item_id: "i-1",
      quantity: 2,
      visibility: "visible",
      world_id: "w-1",
      properties: '{"slot":"hand","enchanted":true}',
      current_durability: 3,
      max_durability: 10,
      is_active: 1,
      name: "Sword",
      description: null,
      category: "weapon",
      rarity: "common",
      definition_properties: '{"slot":"bag","material":"iron"}',
      value: 5,
      weight: 2,
    },);

    expect(out,).toMatchObject({
      worldItemId: "wi-1",
      itemId: "i-1",
      name: "Sword",
      description: "",
      quantity: 2,
      isActive: true,
      properties: { slot: "hand", material: "iron", enchanted: true, },
      value: 5,
      weight: 2,
    },);
  });
});
