// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { getLogger, } from "../../logger";
import { jsonResponse, } from "../http-utils";

/**
 * SQLITE variable-limit headroom: the route caps `ids` at 200, so one chunk
 * is the common case, but the batch is still issued chunk-wise so unbounded
 * callers can never trip `SQLITE_MAX_VARIABLE_NUMBER`.
 */
const DELETE_CHUNK_SIZE = 100;

/**
 * @param ids
 * @param size
 * @returns {string[][]}
 */
export function chunkIds(ids: readonly string[], size: number,): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size,),);
  }

  return chunks;
}

/**
 * Deletes every id that exists in this world in a constant number of
 * statements per chunk, then reports per-id results in input order.
 *
 * Semantics match the historical per-id loop: an unknown or foreign id gets
 * `reason: "not found"` and nothing is deleted for it (chats/location_states
 * teardown happens inside the same transaction as the location row delete),
 * duplicates consume a single deletion, and any statement failure falls back
 * to the original per-id loop so per-id transactions are preserved exactly
 * without leaking raw SQL errors to the client.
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
  const unique = [...new Set(ids,),];

  const validIds = await tryBatchedDelete(database, worldId, unique,);

  const succeeded: string[] = [];
  const failed: { id: string; reason: string }[] = [];

  if (validIds) {
    const present = new Set(validIds,);
    const consumed = new Set<string>();
    for (const id of ids) {
      if (present.has(id,) && !consumed.has(id,)) {
        consumed.add(id,);
        succeeded.push(id,);
      } else {
        failed.push({ id, reason: "not found", },);
      }
    }
  } else {
    // Statement failure: replay one id at a time so the per-id transaction
    // boundary matches the historical behaviour, keeping duplicate semantics
    // and a static error reason.
    const consumed = new Set<string>();
    for (const id of ids) {
      if (consumed.has(id,)) {
        failed.push({ id, reason: "not found", },);
        continue;
      }

      consumed.add(id,);
      try {
        if (await deleteOneInTransaction(database, worldId, id,)) {
          succeeded.push(id,);
        } else {
          failed.push({ id, reason: "not found", },);
        }
      } catch (e) {
        getLogger().error(
          "Batch delete failed",
          e instanceof Error ? e : new Error(String(e,),),
          { worldId, locationId: id, },
        );

        failed.push({ id, reason: "delete failed", },);
      }
    }
  }

  return jsonResponse({ ok: failed.length === 0, succeeded, failed, },);
}

/**
 * @param database
 * @param worldId
 * @param ids
 * @returns {Promise<string[] | null>} the ids deleted, or null when a
 *   statement failed and the caller must fall back to per-id deletes.
 */
async function tryBatchedDelete(
  database: Kysely<DB>,
  worldId: string,
  ids: readonly string[],
): Promise<string[] | null> {
  try {
    return await withTransaction(database, async (trx,) => {
      const validIds: string[] = [];
      for (const chunk of chunkIds(ids, DELETE_CHUNK_SIZE,)) {
        const rows = await trx.selectFrom("locations",).select("id",).where("id", "in", chunk,)
          .where("world_id", "=", worldId,)
          .execute();

        if (rows.length !== chunk.length) {
          throw new Error("not found",);
        }

        validIds.push(...rows.map((row,) => row.id),);
      }

      for (const chunk of chunkIds(validIds, DELETE_CHUNK_SIZE,)) {
        // chats.current_location_id names a unique location id, so no
        // world_id predicate is needed (locations-delete.ts:62-69).
        await trx.updateTable("chats",).set({ current_location_id: null, },)
          .where("current_location_id", "in", chunk,)
          .execute();

        await trx.deleteFrom("location_states",).where("location_id", "in", chunk,).execute();

        const result = await trx.deleteFrom("locations",).where("id", "in", chunk,)
          .where("world_id", "=", worldId,)
          .executeTakeFirst();

        if (result.numDeletedRows !== BigInt(chunk.length,)) {
          throw new Error("not found",);
        }
      }

      return validIds;
    },);
  } catch {
    return null;
  }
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
