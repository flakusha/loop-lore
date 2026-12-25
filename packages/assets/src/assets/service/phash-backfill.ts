// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service - idempotent perceptual-hash backfill for existing assets.
 *
 * `assets.phash` was added after most rows existed, so every legacy row is
 * NULL and the find-similar endpoint cannot see it. This walks
 * `WHERE phash IS NULL` in bounded id-ordered batches and fills the hash for
 * unencrypted image assets from their stored bytes.
 *
 * Running it is the opt-in: it has no config flag gate. It is safe to re-run
 * (filled rows leave the NULL set) and never aborts on one bad row - a
 * missing file, decode failure or decode timeout is logged and left NULL.
 * It only ever writes `phash`, so dedup keys and existing semantics are
 * untouched.
 */
import type { Kysely, } from "kysely";
import { readFileSync, } from "node:fs";
import type { DB, } from "../../../../../src/db/schema";
import { getChildLogger, } from "../../../../../src/logger";
import { isEncryptedAsset, } from "../encryption";
import { getAssetFilePath, } from "./file-system";
import { computePerceptualHash, } from "./phash";

/** Rows walked per query; small enough to bound memory on a large library. */
export const DEFAULT_PHASH_BACKFILL_BATCH_SIZE = 200;

/** Inputs for {@link backfillPerceptualHashes}. */
export interface PhashBackfillOptions {
  /** Open database handle. */
  database: Kysely<DB>;
  /** Upload root the stored `storage_path` values are relative to. */
  uploadDir: string;
  /** Rows per batch (clamped to at least 1). */
  batchSize?: number;
}

/** Why a NULL row was left NULL, counted per reason. */
export interface PhashBackfillSkips {
  nonImage: number;
  encrypted: number;
  missingFile: number;
  undecodable: number;
}

/** Outcome of one backfill run. */
export interface PhashBackfillSummary {
  /** NULL rows visited (already-hashed rows are never scanned). */
  scanned: number;
  /** Rows whose phash was written. */
  filled: number;
  skipped: PhashBackfillSkips;
}

const log = () => getChildLogger("assets:phash-backfill",);

/**
 * Fill `assets.phash` for existing unencrypted image assets.
 * @param options - database handle, upload root and batch size.
 * @returns counts of scanned/filled rows and skip reasons.
 */
export async function backfillPerceptualHashes(
  { database, uploadDir, batchSize = DEFAULT_PHASH_BACKFILL_BATCH_SIZE, }: PhashBackfillOptions,
): Promise<PhashBackfillSummary> {
  const limit = Math.max(1, Math.floor(batchSize,),);
  const summary: PhashBackfillSummary = {
    scanned: 0,
    filled: 0,
    skipped: { nonImage: 0, encrypted: 0, missingFile: 0, undecodable: 0, },
  };

  // Keyset cursor, not OFFSET: rows skipped below stay NULL forever, so
  // re-querying the NULL set without a cursor would revisit them endlessly.
  let cursor = "";
  for (;;) {
    const rows = await database
      .selectFrom("assets",)
      .select(["id", "mime_type", "storage_path", "encryption_tier", "encrypted_key_id",],)
      .where("phash", "is", null,)
      .where("id", ">", cursor,)
      .orderBy("id",)
      .limit(limit,)
      .execute();

    if (rows.length === 0) { break; }
    cursor = rows[rows.length - 1]!.id;

    for (const row of rows) {
      summary.scanned++;

      if (!row.mime_type.startsWith("image/",)) {
        summary.skipped.nonImage++;
        continue;
      }

      if (isEncryptedAsset(row,)) {
        summary.skipped.encrypted++;
        continue;
      }

      let bytes: Buffer;
      try {
        bytes = readFileSync(getAssetFilePath(uploadDir, row.storage_path,),);
      } catch (error) {
        summary.skipped.missingFile++;
        log()?.warn("stored file unreadable; leaving phash NULL", {
          assetId: row.id,
          error: error instanceof Error ? error.message : String(error,),
        },);

        continue;
      }

      const phash = await computePerceptualHash(bytes,);
      if (phash === null) {
        summary.skipped.undecodable++;
        continue;
      }

      await database
        .updateTable("assets",)
        .set({ phash, },)
        .where("id", "=", row.id,)
        .where("phash", "is", null,)
        .execute();

      summary.filled++;
    }
  }

  return summary;
}
