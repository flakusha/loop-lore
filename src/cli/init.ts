// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/cli/init.ts — `bun run init`: run the first-boot promotion writer
 * without booting the server.
 *
 * One writer, one code path: the CLI calls
 * {@link ensureFirstBootPiiSecretsWithOutcome} (the same writer first boot
 * uses), so the promoted `config.local.yaml` is byte-identical to what a
 * prod-like first boot produces for the same defaults. The skip-if-any-config-
 * exists guard stays the default; `--force` is the only override and removes
 * nothing but the promoted file itself.
 */

import "../config/instance-flag";
import fs from "node:fs";
import path from "node:path";
import {
  ensureFirstBootPiiSecretsWithOutcome,
  FIRST_BOOT_FILE,
  hasAnyConfigFile,
} from "../config/load/first-boot";
import type { FirstBootPromotion, } from "../config/load/first-boot";
import { createConfigSchema, } from "../config/schema-class";
import { createLogger, } from "../logger";

/** Options for one init run. */
export interface InitCliOptions {
  /** Project root receiving the promoted file (repo root on a fresh clone). */
  directory: string;
  /** Overwrite an existing promoted file (only that file is removed). */
  force: boolean;
}

/** Outcome of one init run: process exit code plus the operator-facing line. */
export interface InitCliResult {
  /** 0 on success (written, adopted, or nothing to do), 1 on refusal. */
  code: 0 | 1;
  /** Absolute path of the promoted file, when one exists or was written. */
  filePath?: string;
  /** One-line explanation for stdout (success) or stderr (refusal). */
  message: string;
}

/**
 * Parse init argv. Unknown flags are a usage error.
 * @param argv - Args after the script path.
 * @returns The recognized flags.
 * @throws {Error} On any unrecognized argument.
 */
export function parseInitArgs(argv: string[],): { force: boolean } {
  let force = false;
  for (const arg of argv) {
    if (arg === "--force") {
      force = true;
    } else {
      throw new Error(`unknown argument: ${arg} (usage: bun run init [--force])`,);
    }
  }

  return { force, };
}

/**
 * Classify one promotion outcome into the CLI result. The writer decides; this
 * only maps outcomes to exit codes and messages.
 * @param promotion - The writer's outcome.
 * @param directory - Project root the writer ran against.
 * @returns The CLI result for that outcome.
 */
function classifyPromotion(promotion: FirstBootPromotion, directory: string,): InitCliResult {
  const filePath = path.join(directory, FIRST_BOOT_FILE,);
  switch (promotion) {
    case "created":
    case "existed-adopted":
      return { code: 0, filePath, message: `Promoted config written: ${filePath}`, };
    case "existed-restart":
      return {
        code: 1,
        filePath,
        message: `${filePath} already exists; pass --force to overwrite it`,
      };
    case "skipped-operator-config":
      // The writer uses one outcome for "operator owns a config file" and
      // "every secret resolves from the environment"; distinguish by the same
      // file predicate the writer consulted.
      if (hasAnyConfigFile(directory,)) {
        return {
          code: 1,
          message: `Refusing: a config file already exists in ${directory} (the operator owns it); ` +
            "remove it or pass --force to overwrite only the promoted config.local.yaml",
        };
      }

      return { code: 0, message: "Nothing to promote: all PII secrets resolve from the environment.", };
    case "skipped-dev":
      return {
        code: 0,
        message: "Dev environment: built-in fallback secrets are active; nothing to promote.",
      };
  }
}

/**
 * Run one init: fresh clone writes the promoted file through the first-boot
 * writer; any pre-existing config file refuses without touching disk unless
 * `--force` is set (which removes only the promoted file and lets the writer
 * re-create it).
 * @param options - Directory and force flag.
 * @returns The exit code and operator-facing message.
 */
export function runInit(options: InitCliOptions,): InitCliResult {
  const { directory, force, } = options;
  if (force) {
    // Only the promoted file is ever removed; a symlink is unlinked as a link,
    // and the writer's own symlink check still applies to anything replanted.
    fs.rmSync(path.join(directory, FIRST_BOOT_FILE,), { force: true, },);
  }

  const { promotion, } = ensureFirstBootPiiSecretsWithOutcome(
    directory,
    createConfigSchema().defaults,
  );

  return classifyPromotion(promotion, directory,);
}

/**
 * CLI entry: parse argv, run init, print the message on stdout (success) or
 * stderr (refusal), and exit with the mapped code. Usage or write failures
 * exit 2.
 */
async function main(): Promise<void> {
  createLogger();
  try {
    const { force, } = parseInitArgs(Bun.argv.slice(2,),);
    const result = runInit({ directory: process.cwd(), force, },);
    const sink = result.code === 0 ? process.stdout : process.stderr;
    sink.write(`${result.message}\n`,);
    process.exit(result.code,);
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error,)}\n`,);
    process.exit(2,);
  }
}

// Entry-point guard — inert on import; tests call runInit/parseInitArgs directly.
if (import.meta.main) {
  await main();
}
