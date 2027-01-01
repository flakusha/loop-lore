// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Human and JSON rendering for `lolo harness doctor`. */
import { jsonStringifyOr, } from "../utils";
import type { HarnessDoctorGroup, HarnessDoctorReport, } from "./harness-doctor-types";

const GROUP_LABELS: Record<HarnessDoctorGroup, string> = {
  runtime: "Runtime / settings",
  profiles: "Profiles / models",
  usage: "Usage / breakers / quotas",
  queue: "Queue / stats",
  local: "Local readiness",
};

const GROUP_ORDER: HarnessDoctorGroup[] = ["runtime", "profiles", "usage", "queue", "local",];

/**
 * Render the JSON envelope for `--json`: the lolo-style `{ data }` wrapper.
 * @param report - collected readiness report
 * @returns JSON string
 */
export function harnessDoctorJsonEnvelope(report: HarnessDoctorReport,): string {
  return jsonStringifyOr({ data: report, }, "{}",);
}

/**
 * Render the compact grouped human report.
 * @param report - collected readiness report
 * @returns grouped text output
 */
export function formatHarnessDoctorHuman(report: HarnessDoctorReport,): string {
  const counts = { ok: 0, warn: 0, fail: 0, skipped: 0, };
  for (const entry of report.checks) { counts[entry.status] += 1; }

  const lines = [
    `Harness doctor: ${
      report.ok ? "healthy" : "attention required"
    } (ok ${counts.ok}, warn ${counts.warn}, fail ${counts.fail}, skipped ${counts.skipped})`,
  ];

  for (const group of GROUP_ORDER) {
    const entries = report.checks.filter((entry,) => entry.group === group);
    if (entries.length === 0) { continue; }
    lines.push("", GROUP_LABELS[group],);
    for (const entry of entries) {
      lines.push(`  [${entry.status}] ${entry.id}: ${entry.detail}`,);
    }
  }

  return lines.join("\n",);
}
