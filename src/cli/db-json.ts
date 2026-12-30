// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `bun run db:dump` / `bun run db:restore` — JSON database dump/restore CLI.
 *
 * Dumps are bare-named bundle directories under `jsonDumpDir()`; restore only
 * accepts an existing bundle name (never an arbitrary filesystem path). A
 * successful restore requires a process restart, matching the binary backup
 * restore contract.
 */

import "../config/instance-flag";

import { Database, } from "bun:sqlite";
import { randomUUID, } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, } from "../config/load";
import { resolveDbPath, resolveInstanceSlug, } from "../config/state-dir";
import { dbBackupDir, } from "../db/backup-restore";
import {
  dumpDatabaseToJson,
  jsonDumpDir,
  resolveDumpDir,
  restoreDatabaseFromJson,
  validateDumpName,
} from "../db/json-dump";
import { createLogger, } from "../logger";
import {
  argument,
  command,
  constant,
  flag,
  object,
  option,
  optional,
  or,
  runScript,
  string,
  withDefault,
} from "./parser";

/** Optique parser for `db:dump` and `db:restore`. */
export const dbJsonParser = or(
  command(
    "dump",
    object({
      action: constant("dump",),
      name: optional(option("--name", string(),),),
      gzip: withDefault(flag("--gzip",), false,),
    },),
  ),
  command(
    "restore",
    object({
      action: constant("restore",),
      name: argument(string(),),
    },),
  ),
);

function defaultDumpName(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-",);
  return `loop-lore-${resolveInstanceSlug(process.env,)}-${stamp}-${randomUUID().slice(0, 8,)}`;
}

export async function runDbJsonCli(argv = process.argv.slice(2,),): Promise<number> {
  createLogger();
  try {
    const parsed = runScript(dbJsonParser, {
      programName: "db-json",
      args: argv,
      brief: "Dump or restore the SQLite database as a JSON bundle.",
      help: "option",
    },);

    const config = loadConfig();
    const dbPath = resolveDbPath(process.env, config.server,);
    if (!fs.existsSync(dbPath,)) { throw new Error(`Database not found: ${dbPath}`,); }

    if (parsed.action === "dump") {
      const name = parsed.name === undefined ? defaultDumpName() : validateDumpName(parsed.name,);
      const outDir = path.join(jsonDumpDir(), name,);
      if (fs.existsSync(outDir,)) { throw new Error(`Dump "${name}" already exists`,); }

      const sqlite = new Database(dbPath,);
      try {
        const result = await dumpDatabaseToJson({ sqlite, outDir, gzip: parsed.gzip, },);
        process.stdout.write(
          `Dumped ${result.tableCount} tables (${result.rowCount} rows) to ${result.dir}\n`,
        );
      } finally {
        sqlite.close();
      }

      return 0;
    }

    const dumpDir = resolveDumpDir(jsonDumpDir(), parsed.name,);
    const live = new Database(dbPath,);
    let closed = false;
    try {
      const result = await restoreDatabaseFromJson({
        dumpDir,
        livePath: dbPath,
        sqlite: live,
        dir: dbBackupDir(),
        closeDb: async () => {
          closed = true;
          live.close();
        },
      },);

      process.stdout.write(
        `Restored ${result.tableCount} tables (${result.rowCount} rows). ` +
          `Pre-restore backup: ${result.preRestoreBackup}. Restart required.\n`,
      );
    } finally {
      if (!closed) {
        try {
          live.close();
        } catch {
          // Already closed — nothing to release.
        }
      }
    }

    return 0;
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error,)}\n`,);
    return 2;
  }
}

if (import.meta.main) {
  process.exit(await runDbJsonCli(),);
}
