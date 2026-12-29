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
function chunkIds(ids: readonly string[], size: number,): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) {
    chunks.push(ids.slice(i, i + size,),);
  }

  return chunks;
}

/**
 * Deletes every item id that exists in this world in a constant number of
 * statements per chunk, then reports per-id results in input order.
 *
 * Mirrors the locations batch-delete semantics: an unknown or foreign id gets
 * `reason: "not found"` and nothing is deleted for it (placed `world_items`
 * teardown happens inside the same transaction as the definition row delete),
 * duplicates consume a single deletion, and any statement failure falls back
 * to a per-id loop so per-id transactions are preserved without leaking raw
 * SQL errors to the client.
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
    // Statement failure: replay one id at a time so per-id transactions stay
    // isolated, keeping duplicate semantics and a static error reason.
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
          { worldId, itemId: id, },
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
        const rows = await trx.selectFrom("items",).select("id",).where("id", "in", chunk,)
          .where("world_id", "=", worldId,)
          .execute();

        if (rows.length !== chunk.length) {
          throw new Error("not found",);
        }

        validIds.push(...rows.map((row,) => row.id),);
      }

      for (const chunk of chunkIds(validIds, DELETE_CHUNK_SIZE,)) {
        await trx.deleteFrom("world_items",).where("item_id", "in", chunk,)
          .where("world_id", "=", worldId,)
          .execute();

        const result = await trx.deleteFrom("items",).where("id", "in", chunk,)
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
