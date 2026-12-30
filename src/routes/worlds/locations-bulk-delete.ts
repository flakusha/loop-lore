// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { type BulkDeleteOps, handleBulkDelete, } from "../_shared/bulk-delete";

export { chunkIds, } from "../../utils/chunk-ids";

const DELETE_OPS: BulkDeleteOps = {
  selectExistingIds: async (trx, worldId, chunk,) => {
    const rows = await trx.selectFrom("locations",).select("id",).where("id", "in", chunk,)
      .where("world_id", "=", worldId,)
      .execute();

    return rows.map((row,) => row.id);
  },
  deleteChunk: async (trx, worldId, chunk,) => {
    // chats.current_location_id names a unique location id, so no
    // world_id predicate is needed (locations-delete.ts:62-69).
    await trx.updateTable("chats",).set({ current_location_id: null, },)
      .where("current_location_id", "in", chunk,)
      .execute();

    await trx.deleteFrom("location_states",).where("location_id", "in", chunk,).execute();

    const result = await trx.deleteFrom("locations",).where("id", "in", chunk,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    return result.numDeletedRows;
  },
  deleteOneInTransaction,
  failureContext: (id,) => ({ locationId: id, }),
};

/**
 * Deletes every id that exists in this world, reporting per-id results in
 * input order. Unknown/foreign ids get `reason: "not found"`, duplicates
 * consume a single deletion, and statement failures fall back to per-id deletes.
 *
 * @param database
 * @param worldId
 * @param ids
 * @returns {Promise<Response>}
 */
export async function handleBulkDeleteLocations(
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
 * @returns {Promise<boolean>} whether a location row was deleted
 */
async function deleteOneInTransaction(
  database: Kysely<DB>,
  worldId: string,
  id: string,
): Promise<boolean> {
  return await withTransaction(database, async (trx,) => {
    await trx.updateTable("chats",).set({ current_location_id: null, },).where(
      "current_location_id",
      "=",
      id,
    ).execute();

    await trx.deleteFrom("location_states",).where("location_id", "=", id,).execute();

    const locResult = await trx.deleteFrom("locations",).where("id", "=", id,).where(
      "world_id",
      "=",
      worldId,
    ).executeTakeFirst();

    return locResult.numDeletedRows !== 0n;
  },);
}
