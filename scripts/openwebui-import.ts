// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * scripts/openwebui-import.ts — ordered OpenWebUI import runner.
 *
 * Dry-run/plan by default (read-only snapshot; writes only a temp snapshot).
 * Pass --commit with --owner <loop-lore user id> to persist chats and
 * attachment assets. Memories/notes and knowledge re-embed are opt-in flags.
 */
import "../src/config/instance-flag";
import fs from "node:fs";
import {
  argument,
  flag,
  object,
  option,
  optional,
  runScript,
  string,
  withDefault,
} from "../src/cli/parser";
import { loadConfig, } from "../src/config/load";
import { resolveDbPath, } from "../src/config/state-dir";
import { getDatabase, } from "../src/db";
import { OpenWebUiImportError, } from "../src/integrations/openwebui-import/redaction";
import { assertNotOpenWebUiRestoreTarget, } from "../src/integrations/openwebui-import/restore-guard";
import { runOpenWebUiImport, } from "../src/integrations/openwebui-import/runner";
import { createLogger, } from "../src/logger";

/** Optique parser for `bun scripts/openwebui-import.ts`. */
export const openWebUiImportParser = object({
  source: argument(string(),),
  commit: withDefault(flag("--commit",), false,),
  owner: optional(option("--owner", string(),),),
  includeMemories: withDefault(flag("--include-memories",), false,),
  includeNotes: withDefault(flag("--include-notes",), false,),
  knowledgeReembed: withDefault(flag("--knowledge-reembed",), false,),
},);

/**
 * Parse argv, run the import, print the redacted JSON plan.
 * @returns process exit code
 */
async function main(): Promise<number> {
  const args = runScript(openWebUiImportParser, {
    programName: "openwebui-import",
    brief: "Plan or run an ordered, safe OpenWebUI import into loop-lore.",
    description:
      "Dry-run by default. Never auto-imports, ingests knowledge or touches secrets. --commit requires --owner.",
    examples: "  bun scripts/openwebui-import.ts ./openwebui-data\n" +
      "  bun scripts/openwebui-import.ts ./openwebui-data --commit --owner <user-id>",
    help: "option",
  },);

  try {
    let plan;
    if (args.commit) {
      if (!args.owner) {
        throw new OpenWebUiImportError("--commit requires --owner <loop-lore user id>",);
      }

      createLogger();
      const dbPath = resolveDbPath();
      if (fs.existsSync(dbPath,)) {
        assertNotOpenWebUiRestoreTarget(dbPath,);
      }

      const config = loadConfig(process.cwd(),);
      const database = getDatabase();
      try {
        const owner = await database.selectFrom("users",).select("id",)
          .where("id", "=", args.owner,).executeTakeFirst();
        if (!owner) {
          throw new OpenWebUiImportError(`loop-lore user not found: ${args.owner}`,);
        }

        plan = await runOpenWebUiImport({
          sourceRoot: args.source,
          mode: "commit",
          includeMemories: args.includeMemories,
          includeNotes: args.includeNotes,
          knowledgeReembed: args.knowledgeReembed,
          commit: {
            database,
            config,
            userId: owner.id,
            uploadDir: config.assets.uploadDir,
          },
        },);
      } finally {
        await database.destroy();
      }
    } else {
      plan = await runOpenWebUiImport({
        sourceRoot: args.source,
        includeMemories: args.includeMemories,
        includeNotes: args.includeNotes,
        knowledgeReembed: args.knowledgeReembed,
      },);
    }

    process.stdout.write(`${JSON.stringify(plan, null, 2,)}\n`,);
    return 0;
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error,)}\n`,);
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await main(),);
}
