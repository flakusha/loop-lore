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
import { CONFIG_FILES, DEFAULT_CONFIG_FILES, LOCAL_CONFIG_FILES, } from "../config/load/constants";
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
  /** Set an existing promoted file aside; discard it only when the writer publishes a fresh one. */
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
 * Name one existing operator-owned config file for refusal messages.
 * @param directory - Project root to scan.
 * @returns The first existing candidate file name, if any.
 */
function existingOperatorConfig(directory: string,): string | undefined {
  for (const name of [...CONFIG_FILES, ...DEFAULT_CONFIG_FILES, ...LOCAL_CONFIG_FILES,]) {
    if (fs.existsSync(path.join(directory, name,),)) { return name; }
  }

  return undefined;
}

/**
 * Classify one promotion outcome into the CLI result. The writer decides; this
 * only maps outcomes to exit codes and messages.
 * @param promotion - The writer's outcome.
 * @param directory - Project root the writer ran against.
 * @param forcedAside - True when an existing promoted file was set aside for this run.
 * @returns The CLI result for that outcome.
 */
export function classifyPromotion(
  promotion: FirstBootPromotion,
  directory: string,
  forcedAside: boolean,
): InitCliResult {
  const filePath = path.join(directory, FIRST_BOOT_FILE,);
  switch (promotion) {
    case "created":
      return { code: 0, filePath, message: `Promoted config written: ${filePath}`, };
    case "existed-adopted":
      return { code: 0, filePath, message: `Promoted config adopted: ${filePath}`, };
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
        const operatorFile = existingOperatorConfig(directory,) ?? "config.yaml";
        if (forcedAside) {
          return {
            code: 1,
            message: `Refusing: operator-owned config file ${operatorFile} exists in ${directory}; ` +
              "the promoted config.local.yaml was left unchanged and no secrets were written",
          };
        }

        return {
          code: 1,
          message: `Refusing: operator-owned config file ${operatorFile} exists in ${directory}; ` +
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
 * writer; any pre-existing config file refuses without touching disk. With
 * `--force`, an existing promoted file is first renamed to a sibling aside
 * path so the writer sees the fresh-clone state, and the aside copy is
 * restored on every non-published outcome or throw — `--force` only ever
 * discards the old file after the writer has actually published a new one.
 * @param options - Directory and force flag.
 * @returns The exit code and operator-facing message.
 * @throws Whatever the writer throws, after restoring any aside file.
 */
export function runInit(options: InitCliOptions,): InitCliResult {
  const { directory, force, } = options;
  const promotedPath = path.join(directory, FIRST_BOOT_FILE,);
  let aside: string | undefined;
  if (force && fs.existsSync(promotedPath,)) {
    aside = `${promotedPath}.${process.pid}.init-aside`;
    fs.renameSync(promotedPath, aside,);
  }

  try {
    const { promotion, } = ensureFirstBootPiiSecretsWithOutcome(
      directory,
      createConfigSchema().defaults,
    );

    const result = classifyPromotion(promotion, directory, aside !== undefined,);
    if (aside === undefined) { return result; }
    if (promotion === "created" || promotion === "existed-adopted") {
      fs.rmSync(aside, { force: true, },);
    } else {
      fs.renameSync(aside, promotedPath,);
    }

    return result;
  } catch (error) {
    // A throw must never lose the operator's file: restore it unless the
    // writer already published a fresh promotion in its place.
    if (aside !== undefined && !fs.existsSync(promotedPath,)) {
      fs.renameSync(aside, promotedPath,);
    }

    throw error;
  }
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
