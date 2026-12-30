// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { type BulkDeleteOps, handleBulkDelete, } from "../_shared/bulk-delete";

const DELETE_OPS: BulkDeleteOps = {
  selectExistingIds: async (trx, worldId, chunk,) => {
    const rows = await trx.selectFrom("items",).select("id",).where("id", "in", chunk,)
      .where("world_id", "=", worldId,)
      .execute();

    return rows.map((row,) => row.id);
  },
  deleteChunk: async (trx, worldId, chunk,) => {
    await trx.deleteFrom("world_items",).where("item_id", "in", chunk,)
      .where("world_id", "=", worldId,)
      .execute();

    const result = await trx.deleteFrom("items",).where("id", "in", chunk,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    return result.numDeletedRows;
  },
  deleteOneInTransaction,
  failureContext: (id,) => ({ itemId: id, }),
};

/**
 * Deletes every item id that exists in this world, reporting per-id results in
 * input order. Unknown/foreign ids get `reason: "not found"`, duplicates
 * consume a single deletion, and statement failures fall back to per-id deletes.
 *
 * @param database
 * @param worldId
 * @param ids
 * @returns {Promise<Response>}
 */
export async function handleBulkDeleteDefinitions(
  database: Kysely<DB>,
  worldId: string,
  ids: readonly string[],
): Promise<Response> {
  return await handleBulkDelete(database, worldId, ids, DELETE_OPS,);
}

/**
 * @param database
 * @param worldId
 * @param id
 * @returns {Promise<boolean>} whether an item row was deleted
 */
async function deleteOneInTransaction(
  database: Kysely<DB>,
  worldId: string,
  id: string,
): Promise<boolean> {
  return await withTransaction(database, async (trx,) => {
    await trx.deleteFrom("world_items",).where("item_id", "=", id,).where("world_id", "=", worldId,)
      .execute();

    const itemResult = await trx.deleteFrom("items",).where("id", "=", id,).where(
      "world_id",
      "=",
      worldId,
    ).executeTakeFirst();

    return itemResult.numDeletedRows > 0n;
  },);
}
