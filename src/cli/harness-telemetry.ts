// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness telemetry read wrappers behind `lolo harness ledger|metrics|usage aggregate`.
 * All call existing admin-gated `/api/v1/harness/*` routes.
 */
import { call, callText, type HarnessOptions, } from "./harness-client";
import type { HeadlessResult, } from "./headless";

export function harnessLedger(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/ledger", options,);
}

export function harnessMetrics(options: HarnessOptions = {},): Promise<HeadlessResult<string>> {
  return callText("/api/v1/harness/metrics", options,);
}

export function harnessUsageAggregate(options: HarnessOptions = {},): Promise<HeadlessResult<unknown>> {
  return call("/api/v1/harness/usage/aggregate", options,);
}
