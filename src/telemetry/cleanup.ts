// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import type { DB, } from "../db/schema";
import type { Kysely, } from "kysely";
import { getLogger, } from "../logger";
import { getRetentionDays, } from "./service";

const CHUNK_SIZE = 5_000;

/**
 * Run one retention cleanup pass. Runs even when event collection is
 * disabled: rows recorded before the sink was turned off still age out.
 * @param db
 * @returns {Promise<void>}
 */
export async function runRetentionCleanup(db: Kysely<DB>,): Promise<void> {
// hint: Logic changed on both sides. Requires understanding intent of each change.
  const log = getLogger().child({ module: "telemetry", },);
  const days = getRetentionDays();

  // Defense in depth: a non-positive window builds a future cutoff and
  // deletes every row. Never reach the delete query with an invalid value.
  if (!Number.isFinite(days,) || days <= 0) {
    log.warn("Retention cleanup skipped: invalid retention days", { retentionDays: days, },);
    return;
  }

  const cutoff = new Date(Date.now() - days * 86_400_000,).toISOString();

  let deleted = 0;
  try {
    while (true) {
      const deletedInChunk = await db.transaction().execute(async (trx,) => {
        const rows = await trx
          .selectFrom("telemetry_events",)
          .select("id",)
          .where("created_at", "<", cutoff,)
          .orderBy("created_at", "asc",)
          .limit(CHUNK_SIZE,)
          .execute();

        if (rows.length === 0) { return 0; }

        const result = await trx
          .deleteFrom("telemetry_events",)
          .where("id", "in", rows.map((row,) => row.id),)
          .executeTakeFirst();

        const resultShape = result as unknown as { numDeletedRows?: number | bigint } | undefined;
        return Number(resultShape?.numDeletedRows ?? rows.length,);
      },);

      deleted += deletedInChunk;
      if (deletedInChunk < CHUNK_SIZE) { break; }
    }

    log.info("Retention cleanup complete", { retentionDays: days, cutoff, deleted, },);
  } catch (error: unknown) {
    log.warn("Retention cleanup failed", { error: String(error,), },);
  }
}

/** Rows deleted per statement; retention never runs one unbounded delete. */
export const TELEMETRY_RETENTION_CHUNK_SIZE = 5_000;
