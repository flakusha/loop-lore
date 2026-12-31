// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `lolo harness doctor`: bounded read-only readiness probes over the existing
 * `/api/v1/harness/*` read endpoints plus local check-report, GPG, disk and
 * exec-log facts. Never mutates config, boots a server, or prints secrets or
 * home paths; failures degrade to explicit per-check statuses.
 */
import { formatHarnessDoctorHuman, harnessDoctorJsonEnvelope, } from "./harness-doctor-format";
import { collectHarnessHttpChecks, } from "./harness-doctor-http";
import { collectHarnessLocalChecks, } from "./harness-doctor-local";
import type {
  HarnessDoctorCliOptions,
  HarnessDoctorOptions,
  HarnessDoctorReport,
} from "./harness-doctor-types";

export {
  check,
  CHECK_REPORT_RELATIVE,
  DEFAULT_TIMEOUT_MS,
  MAX_DETAIL_CHARS,
  MAX_ERROR_CHARS,
  redactDoctorText,
} from "./harness-doctor-types";
export type {
  HarnessDoctorCheck,
  HarnessDoctorCheckStatus,
  HarnessDoctorCommandResult,
  HarnessDoctorCommandRunner,
  HarnessDoctorFsStats,
  HarnessDoctorGroup,
} from "./harness-doctor-types";
export type { HarnessDoctorCliOptions, HarnessDoctorOptions, HarnessDoctorReport, };
export { formatHarnessDoctorHuman, harnessDoctorJsonEnvelope, } from "./harness-doctor-format";

/**
 * Collect the bounded harness readiness report.
 * @param options - token/base resolution plus local probe seams
 * @returns grouped checks and overall readiness (`ok` is false on any fail)
 */
export async function collectHarnessDoctor(
  options: HarnessDoctorOptions = {},
): Promise<HarnessDoctorReport> {
  const cwd = options.cwd ?? process.cwd();
  const httpChecks = await collectHarnessHttpChecks(options,);
  const localChecks = collectHarnessLocalChecks(options, cwd,);
  const checks = [...httpChecks, ...localChecks,];
  return {
    ok: checks.every((entry,) => entry.status !== "fail"),
    generatedAt: new Date().toISOString(),
    checks,
  };
}

/**
 * Collect, print and return the process exit code for `lolo harness doctor`.
 * @param options - probe options plus JSON flag and output sink
 * @returns 0 when no check failed, 1 on a hard readiness/HTTP failure
 */
export async function runHarnessDoctor(options: HarnessDoctorCliOptions,): Promise<0 | 1> {
  const report = await collectHarnessDoctor(options,);
  options.write(
    `${options.json ? harnessDoctorJsonEnvelope(report,) : formatHarnessDoctorHuman(report,)}\n`,
  );

  return report.ok ? 0 : 1;
}
