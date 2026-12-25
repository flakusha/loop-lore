// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 270
import { Elysia, t, } from "elysia";
import {
  applyDurabilityDamage,
  calculateEquipmentModifiers,
  canEquipItem,
  type CombatStats,
  type EquipmentItem,
  repairItem,
  toEquipmentItem,
} from "../../battle";
import { jsonParseOr, } from "../../utils";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { internalError, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { log, } from "./log";
import { lootWritebackRoutes, } from "./loot-writeback";
import type { HandlerOpts, } from "./types";

/** Any-object schema: validates the value is a JSON object without pinning its fields. */
const JsonObject = t.Record(t.String(), t.Any(),);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { battle: { equipment: { ...; }; }; }; } & ... 4 more ... & { ...; }, { ...; }, { ...; }>}
 */
export function equipmentRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  return new Elysia({ name: "battle-equipment", },)
    .post(
      `${prefix}/battle/equipment/calculate`,
      (ctx,) => {
        try {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const body = ctx.body as { items: EquipmentItem[] };
          const modifiers = calculateEquipmentModifiers(body.items,);
          return jsonResponse(modifiers,);
        } catch (error) {
          return internalError(log(), "Failed to calculate equipment modifiers", error,);
        }
      },
      {
        body: t.Object({ items: t.Array(JsonObject,), },),
        response: { 200: SuccessResponse, 401: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
        detail: {
          summary: "Calculate equipment modifiers",
          description: "Calculate stat modifiers from equipped items.",
          tags: ["Battle",],
        },
      },
    )
    .post(
      `${prefix}/battle/equipment/calculate-from-items`,
      async (ctx,) => {
        try {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const body = ctx.body as { itemIds: string[]; equipped?: Record<string, boolean> };

          if (!Array.isArray(body.itemIds,) || body.itemIds.length === 0) {
            return jsonError("itemIds must be a non-empty array", 400,);
          }

          const rows = await database
            .selectFrom("items",)
            .innerJoin("worlds", "worlds.id", "items.world_id",)
            .select([
              "items.id",
              "items.name",
              "items.description",
              "items.category",
              "items.rarity",
              "items.properties",
            ],)
            .where("items.id", "in", body.itemIds,)
            .where("worlds.owner_id", "=", userId,)
            // Pending definitions cannot be equipped.
            .where("items.approved_at", "is not", null,)
            .execute();

          const byId = new Map<string, (typeof rows)[number]>();
          for (const row of rows) {
            byId.set(row.id, row,);
          }

          const equipment: EquipmentItem[] = [];
          for (const id of body.itemIds) {
            const row = byId.get(id,);
            if (!row) { continue; }
            const item = toEquipmentItem({
              id: row.id,
              name: row.name,
              description: row.description ?? "",
              category: row.category,
              rarity: row.rarity,
              properties: jsonParseOr<Record<string, unknown>>(row.properties, {},),
            },);

            if (body.equipped?.[id]) { item.equipped = true; }
            equipment.push(item,);
          }

          return jsonResponse(calculateEquipmentModifiers(equipment,),);
        } catch (error) {
          return internalError(log(), "Failed to calculate modifiers from item IDs", error,);
        }
      },
      {
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Calculate modifiers from world item IDs",
          description: "Resolve world item definitions and compute equipment stat modifiers.",
          tags: ["Battle",],
        },
      },
    )
    .post(
      `${prefix}/battle/equipment/can-equip`,
      (ctx,) => {
        try {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const body = ctx.body as {
            item: EquipmentItem;
            characterLevel: number;
            characterStats: CombatStats;
          };

          const result = canEquipItem(body.item, body.characterLevel, body.characterStats,);
          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to check equip eligibility", error,);
        }
      },
      {
        body: t.Object({
          item: JsonObject,
          characterLevel: t.Number(),
          characterStats: JsonObject,
        },),
        response: { 200: SuccessResponse, 401: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
        detail: {
          summary: "Check if item can be equipped",
          description: "Check level and stat requirements for equipment.",
          tags: ["Battle",],
        },
      },
    )
    .post(
      `${prefix}/battle/equipment/durability`,
      (ctx,) => {
        try {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const body = ctx.body as { item: EquipmentItem; damage: number };
          const updated = applyDurabilityDamage(body.item, body.damage,);
          return jsonResponse(updated,);
        } catch (error) {
          return internalError(log(), "Failed to apply durability damage", error,);
        }
      },
      {
        body: t.Object({
          item: JsonObject,
          damage: t.Number(),
        },),
        response: { 200: SuccessResponse, 401: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
        detail: {
          summary: "Apply durability damage",
          description: "Reduce item durability from combat usage.",
          tags: ["Battle",],
        },
      },
    )
    .post(
      `${prefix}/battle/equipment/repair`,
      (ctx,) => {
        try {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const body = ctx.body as {
            item: EquipmentItem;
            repairAmount: number;
            goldCost: number;
          };

          const result = repairItem(body.item, body.repairAmount, body.goldCost,);
          return jsonResponse(result,);
        } catch (error) {
          return internalError(log(), "Failed to repair item", error,);
        }
      },
      {
        body: t.Object({
          item: JsonObject,
          repairAmount: t.Number(),
          goldCost: t.Number(),
        },),
        response: { 200: SuccessResponse, 401: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
        detail: {
          summary: "Repair item durability",
          description: "Restore item durability at a gold cost.",
          tags: ["Battle",],
        },
      },
    )
    .use(lootWritebackRoutes(opts, prefix,),);
}
