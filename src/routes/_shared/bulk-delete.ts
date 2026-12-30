// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { withTransaction, } from "../../db/transaction";
import { getLogger, } from "../../logger";
import { chunkIds, } from "../../utils/chunk-ids";
import { jsonResponse, } from "../http-utils";

/**
 * SQLITE variable-limit headroom: the route caps `ids` at 200, so one chunk
 * is the common case, but the batch is still issued chunk-wise so unbounded
 * callers can never trip `SQLITE_MAX_VARIABLE_NUMBER`.
 */
const DELETE_CHUNK_SIZE = 100;

export interface BulkDeleteOps {
  /** Select ids that exist in `worldId` for the given chunk. */
  selectExistingIds: (
    trx: Kysely<DB>,
    worldId: string,
    chunk: string[],
  ) => Promise<string[]>;
  /** Tear down dependents and delete the rows in `chunk`; return deleted count. */
  deleteChunk: (
    trx: Kysely<DB>,
    worldId: string,
    chunk: string[],
  ) => Promise<bigint>;
  /** Delete one id in its own transaction, returning whether a row was deleted. */
  deleteOneInTransaction: (
    database: Kysely<DB>,
    worldId: string,
    id: string,
  ) => Promise<boolean>;
  /** Extra log fields identifying the failing entity kind. */
  failureContext: (id: string,) => Record<string, string>;
}

/**
 * Deletes every id that exists in this world in a constant number of
 * statements per chunk, then reports per-id results in input order.
 *
 * Semantics: an unknown or foreign id gets `reason: "not found"` and nothing
 * is deleted for it (dependent teardown happens inside the same transaction
 * as the row delete), duplicates consume a single deletion, and any statement
 * failure falls back to a per-id loop so per-id transactions are preserved
 * without leaking raw SQL errors to the client.
 *
 * @param database
 * @param worldId
 * @param ids
 * @param ops table-specific select/teardown/delete callbacks
 * @returns {Promise<Response>}
 */
export async function handleBulkDelete(
  database: Kysely<DB>,
  worldId: string,
  ids: readonly string[],
  ops: BulkDeleteOps,
): Promise<Response> {
  const unique = [...new Set(ids,),];

  const validIds = await tryBatchedDelete(database, worldId, unique, ops,);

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
        if (await ops.deleteOneInTransaction(database, worldId, id,)) {
          succeeded.push(id,);
        } else {
          failed.push({ id, reason: "not found", },);
        }
      } catch (e) {
        getLogger().error(
          "Batch delete failed",
          e instanceof Error ? e : new Error(String(e,),),
          { worldId, ...ops.failureContext(id,), },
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
 * @param ops
 * @returns {Promise<string[] | null>} the ids deleted, or null when a
 *   statement failed and the caller must fall back to per-id deletes.
 */
async function tryBatchedDelete(
  database: Kysely<DB>,
  worldId: string,
  ids: readonly string[],
  ops: BulkDeleteOps,
): Promise<string[] | null> {
  try {
    return await withTransaction(database, async (trx,) => {
      const validIds: string[] = [];
      for (const chunk of chunkIds(ids, DELETE_CHUNK_SIZE,)) {
        const existingIds = await ops.selectExistingIds(trx, worldId, chunk,);
        if (existingIds.length !== chunk.length) {
          throw new Error("not found",);
        }

        validIds.push(...existingIds,);
      }

      for (const chunk of chunkIds(validIds, DELETE_CHUNK_SIZE,)) {
        const deletedRows = await ops.deleteChunk(trx, worldId, chunk,);
        if (deletedRows !== BigInt(chunk.length,)) {
          throw new Error("not found",);
        }
      }

      return validIds;
    },);
  } catch {
    return null;
  }
}
