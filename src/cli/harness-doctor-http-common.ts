// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared HTTP failure/shape helpers for doctor probes. */
import { isRecord, } from "../utils";
import { check, type HarnessDoctorCheck, redactDoctorText, } from "./harness-doctor-types";

export function httpFailure(
  group: HarnessDoctorCheck["group"],
  id: string,
  result: { error: string; status?: number },
): HarnessDoctorCheck {
  const error = redactDoctorText(result.error,);
  if (result.status === 401 || result.status === 403) {
    return check(group, id, "fail", `unauthorized (HTTP ${result.status}): ${error}`,);
  }

  if (result.status === 503) {
    return check(group, id, "skipped", `harness runtime not composed (HTTP 503): ${error}`,);
  }

  if (result.status === 404) {
    return check(group, id, "skipped", `endpoint unavailable (HTTP 404): ${error}`,);
  }

  if (result.status !== undefined) {
    return check(group, id, "fail", `HTTP ${result.status}: ${error}`,);
  }

  return check(group, id, "fail", `unreachable: ${error}`,);
}

export function recordsFrom(data: unknown, key: string,): Record<string, unknown>[] | undefined {
  if (!isRecord(data,) || !Array.isArray(data[key],)) { return undefined; }
  return (data[key] as unknown[]).filter(isRecord,);
}
