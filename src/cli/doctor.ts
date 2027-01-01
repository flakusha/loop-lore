// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/cli/doctor.ts — `bun run doctor`: print the full startup check report
 * without a running server. Both consumers (this CLI and /health/ready) call
 * the same `collectStartupChecks` module. Exit 0 when required checks pass;
 * optional surfaces being off is healthy, not an error. Exit 2 = bootstrap.
 */
import "../config/instance-flag";
import type { Kysely, } from "kysely";
import { renderDoctorReport, } from "../assistant/commands/doctor";
import { renderMessage, } from "../assistant/commands/i18n/system-message";
import { loadConfig, } from "../config/load";
import { getDatabase, } from "../db";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createI18nContext, } from "../middleware/i18n";
import { collectStartupChecks, type StartupReport, } from "../server/startup-checks";
import { jsonStringifyOr, } from "../utils";
import { flag, object, runScript, withDefault, } from "./parser";

/** Optique parser for `bun run doctor` — `--help` renders via the shared wrapper. */
export const doctorParser = object({
  json: withDefault(flag("--json",), false,),
},);

/**
 * Collect the full startup report through the shared module.
 * @param config - loaded app config
 * @param db - database handle
 * @returns checks, resolved paths and aggregate readiness
 */
export async function collectDoctorChecks(
  config: Parameters<typeof collectStartupChecks>[0]["config"],
  db: Kysely<DB>,
): Promise<StartupReport> {
  return collectStartupChecks({ config, database: db, },);
}

/** JSON envelope for `--json`: the lolo-style `{ data }` wrapper. */
export function doctorJsonEnvelope(report: StartupReport,): string {
  return jsonStringifyOr({
    data: {
      allOk: report.requiredOk,
      ready: report.ready,
      paths: report.paths,
      pending: report.pending,
      checks: report.checks,
    },
  }, "{}",);
}

/**
 * Exit code: fail only on required checks. Missing providers/model roles are
 * optional-configured surfaces, not a broken instance.
 * @returns The process exit code.
 */
export function doctorExitCode(report: StartupReport,): 0 | 1 {
  return report.requiredOk ? 0 : 1;
}

/** Sinks and inputs for {@link runDoctorReport}; `main` supplies the real ones. */
export interface DoctorRunOptions {
  /** The collected startup report (injected in tests). */
  report: StartupReport;
  /** JSON envelope instead of the rendered report. */
  json: boolean;
  /** Output sink (stdout in main). */
  write: (text: string,) => void;
}

/**
 * Print the report through the existing renderer (or the JSON envelope).
 * @param options - Report, format flag, and output sink.
 * @returns 0 when required checks pass, 1 otherwise.
 */
export function runDoctorReport(options: DoctorRunOptions,): 0 | 1 {
  const { report, json, write, } = options;
  // StartupCheck is structurally compatible with the renderer's SetupCheck.
  write(
    `${
      json
        ? doctorJsonEnvelope(report,)
        : renderMessage(renderDoctorReport(report.checks,), createI18nContext("en",).t,)
    }\n`,
  );

  return doctorExitCode(report,);
}

/**
 * CLI entry: parse argv, bootstrap config + DB, collect the report, print,
 * exit. Usage or bootstrap errors exit 2.
 */
async function main(): Promise<void> {
  createLogger();
  try {
    const { json, } = runScript(doctorParser, {
      programName: "doctor",
      brief: "Print the full startup check report without a running server.",
      help: "option",
    },);

    const config = loadConfig(process.cwd(),);
    const report = await collectDoctorChecks(config, getDatabase(),);
    process.exit(runDoctorReport({
      report,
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

// Entry-point guard — inert on import; tests inject reports into runDoctorReport.
if (import.meta.main) {
  await main();
}
