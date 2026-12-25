// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor Items Routes
 *
 * CRUD for per-actor inventory items.
 */

import type { Elysia, } from "elysia";
import type { Db, } from "../db";
import { AssetLinkEntity, EquipState, } from "../db/enums";
import { actorItemsGameplayRoutes, } from "./actor-items/service";
import { createEntityRoutes, } from "./entity-routes";
import type { ConfigHandlerOpts, } from "./http-utils/handler-context";
import { HttpStatus, type HttpStatusCode, } from "./http-utils/status";

/**
 * Additive grid DTO enrichment: resolve `imageUrl` for rows linked to an
 * item DEFINITION (`actor_items.item_id`) from its live `asset_links` row
 * (`entity_type=item`, `archived_at IS NULL`). Rows without a live picture
 * keep the field absent, so the wire shape only grows when data exists.
 * @param database
 * @param rows
 */
async function enrichWithDefinitionImages(
  database: Db,
  rows: Record<string, unknown>[],
): Promise<void> {
  const itemIds = [
    ...new Set(
      rows.map((row,) => row.item_id).filter((id,): id is string => typeof id === "string"),
    ),
  ];

  if (itemIds.length === 0) { return; }

  const links = await database
    .selectFrom("asset_links",)
    .select(["entity_id", "asset_id",],)
    .where("entity_type", "=", AssetLinkEntity.Item,)
    .where("archived_at", "is", null,)
    .where("entity_id", "in", itemIds,)
    .execute();

  const byItem = new Map(links.map((link,) => [link.entity_id, `/api/v1/assets/${link.asset_id}/raw`,]),);

  for (const row of rows) {
    const imageUrl = typeof row.item_id === "string" ? byItem.get(row.item_id,) : undefined;
    if (imageUrl) { row.imageUrl = imageUrl; }
  }
}

/**
 * @param opts
 * @param opts.database
 * @param opts.config
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, {}, { derive: {}; resolve: {}; schema: {}; standaloneSchema: {}; response: {}; }, { ...; }>}
 */
export function actorItemsRoutes(opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  const crud = createEntityRoutes(
    {
      parentPrefix: "actors",
      parentParam: "actorId",
      entityPath: "items",
      entityName: "Item",
      tableName: "actor_items",
      parentFk: "actor_id",
      ownershipTable: "actors",
      ownershipFkColumn: "user_id",
      orderBy: [
        { column: "sort_order", dir: "asc", },
        { column: "created_at", dir: "desc", },
      ],
      filterField: { param: "type", column: "item_type", },
      fieldMappings: {
        name: "name",
        description: "description",
        itemType: "item_type",
        quantity: "quantity",
        value: "value",
        weight: "weight",
        tags: "tags",
        metadata: "metadata",
        equipped: "equipped",
        sortOrder: "sort_order",
      },
      jsonFields: ["tags", "metadata",],
      defaults: {
        itemType: "misc",
        quantity: 1,
        equipped: EquipState.Unequipped,
        sortOrder: 0,
      },
      createRequired: ["name",],
      enrichListRows: enrichWithDefinitionImages,
      writeGuard: async ({ body, },): Promise<
        { ok: true } | { ok: false; status: HttpStatusCode; message: string }
      > =>
        Object.hasOwn(body, "equipped",)
          ? {
            ok: false,
            status: HttpStatus.BadRequest,
            message:
              "equipped is managed by the gameplay equip/unequip routes (/items/:itemId/equip or /items/:itemId/unequip)",
          }
          : { ok: true, },
    },
    opts,
    prefix,
  );

  return crud.use(actorItemsGameplayRoutes(opts, prefix,),);
}
