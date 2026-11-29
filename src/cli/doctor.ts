// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/cli/doctor.ts — `bun run doctor`: print the setup-state report without a
 * running server.
 *
 * One renderer, one check set: the CLI calls the same `setupChecks` the
 * setup-state endpoint consumes and renders through the existing
 * `renderDoctorReport` (the /doctor assistant command's renderer) — no second
 * renderer, no HTTP dependency. Bootstrap reuses the server's init helpers
 * (`loadConfig`, lazy `getDatabase`). Exit codes: 0 all checks ok, 1 any check
 * failing, 2 usage or bootstrap error.
 */

import "../config/instance-flag";
import type { Kysely, } from "kysely";
import { renderDoctorReport, } from "../assistant/commands/doctor";
import { loadConfig, } from "../config/load";
import { getDatabase, } from "../db";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { type SetupCheck, setupChecks, } from "../routes/setup/checks";
import { jsonStringifyOr, } from "../utils";

/** Parsed doctor argv. */
export interface DoctorArgs {
  /** Emit the JSON envelope instead of the rendered report. */
  json: boolean;
}

/**
 * Parse doctor argv. Any unrecognized argument is a usage error.
 * @param argv - Args after the script path.
 * @returns The recognized flags.
 * @throws {Error} On any unrecognized argument.
 */
export function parseDoctorArgs(argv: string[],): DoctorArgs {
  let json = false;
  for (const arg of argv) {
    if (arg === "--json") {
      json = true;
    } else {
      throw new Error(`unknown argument: ${arg} (usage: bun run doctor [--json])`,);
    }
  }

  return { json, };
}

/**
 * Collect the setup checks through the shared probe module (stable ids, stable
 * order — the same call the setup-state endpoint makes).
 * @param config - Loaded app config.
 * @param db - Optional database handle for model-role overrides.
 * @returns The checks, always the same ids in the same order.
 */
export async function collectDoctorChecks(
  config: Parameters<typeof setupChecks>[0],
  db?: Kysely<DB>,
): Promise<SetupCheck[]> {
  return setupChecks(config, db,);
}

/** JSON envelope for `--json`: the lolo-style `{ data }` wrapper. */
export function doctorJsonEnvelope(checks: SetupCheck[],): string {
  const allOk = checks.every((check,) => check.ok);
  return jsonStringifyOr({ data: { allOk, checks, }, }, "{}",);
}

/**
 * Exit code for a check set: 0 when every check is ok, 1 otherwise.
 * @returns The process exit code.
 */
export function doctorExitCode(checks: SetupCheck[],): 0 | 1 {
  return checks.every((check,) => check.ok) ? 0 : 1;
}

/** Sinks and inputs for {@link runDoctorReport}; `main` supplies the real ones. */
export interface DoctorRunOptions {
  /** The collected setup checks (injected in tests). */
  checks: SetupCheck[];
  /** JSON envelope instead of the rendered report. */
  json: boolean;
  /** Output sink (stdout in main). */
  write: (text: string,) => void;
}

/**
 * Print the report through the existing renderer (or the JSON envelope) and
 * return the mapped exit code. `checks` may be empty.
 * @param options - Checks, format flag, and output sink.
 * @returns 0 when all checks are ok, 1 when any fails.
 */
export function runDoctorReport(options: DoctorRunOptions,): 0 | 1 {
  const { checks, json, write, } = options;
  write(`${json ? doctorJsonEnvelope(checks,) : renderDoctorReport(checks,)}\n`,);
  return doctorExitCode(checks,);
}

/**
 * CLI entry: parse argv, bootstrap config + lazy DB via the server's init
 * helpers, collect the checks, print, exit. Usage or bootstrap errors exit 2.
 */
async function main(): Promise<void> {
  createLogger();
  try {
    const { json, } = parseDoctorArgs(Bun.argv.slice(2,),);
    const config = loadConfig(process.cwd(),);
    const db = getDatabase();
    const checks = await collectDoctorChecks(config, db,);
    process.exit(runDoctorReport({
      checks,
      json,
      write: (text,) => {
        process.stdout.write(text,);
      },
    },),);
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error,)}\n`,);
    process.exit(2,);
  }
}

// Entry-point guard — inert on import; tests inject checks into runDoctorReport.
if (import.meta.main) {
  await main();
}
