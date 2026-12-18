// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * scripts/phash-backfill.ts - fill `assets.phash` for existing image assets.
 *
 * The find-similar endpoint can only rank rows that already carry a hash, and
 * every row written before the opt-in perceptual hash existed is NULL.
 * Running this script IS the opt-in; it has no config flag and writes only
 * `phash`, never a dedup key. Idempotent: re-running skips filled rows.
 *
 * Usage: `bun run phash:backfill [--batch-size N]`
 */
import {
  backfillPerceptualHashes,
  DEFAULT_PHASH_BACKFILL_BATCH_SIZE,
} from "@loop-lore/assets/assets/service/phash-backfill";
import { integer, object, option, runScript, withDefault, } from "../src/cli/parser";
import { loadConfig, } from "../src/config/load";
import { getDatabase, } from "../src/db/index";
import { createLogger, } from "../src/logger";

/**
 * Open the configured DB and upload root, run the backfill, print the summary.
 * @returns 0 (bad rows are counted, never fatal).
 */
export async function main(): Promise<number> {
  const args = runScript(
    object({
      batchSize: withDefault(option("--batch-size", integer({ min: 1, },),), DEFAULT_PHASH_BACKFILL_BATCH_SIZE,),
    },),
    {
      programName: "phash:backfill",
      brief: "Fill assets.phash for existing unencrypted image assets.",
      help: "option",
    },
  );

  const config = loadConfig();
  const database = getDatabase();
  try {
    const summary = await backfillPerceptualHashes({
      database,
      uploadDir: config.assets.uploadDir,
      batchSize: args.batchSize,
    },);

    console.log("--- phash:backfill summary ---",);
    console.log(`scanned       : ${summary.scanned}`,);
    console.log(`filled        : ${summary.filled}`,);
    console.log(`skipped       : ${JSON.stringify(summary.skipped,)}`,);
  } finally {
    await database.destroy();
  }

  return 0;
}

if (import.meta.main) {
  createLogger({ level: "info", },);
  process.exit(await main(),);
}
