// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Stats and last-run failure digest checks for `lolo harness doctor`. */
import { asNumber, isRecord, } from "../utils";
import { httpFailure, recordsFrom, } from "./harness-doctor-http-common";
import { check, type HarnessDoctorCheck, MAX_ERROR_CHARS, } from "./harness-doctor-types";
import type { HeadlessResult, } from "./headless";

export function statsCheck(result: HeadlessResult<unknown>,): HarnessDoctorCheck {
  if (!result.ok) { return httpFailure("queue", "stats", result,); }
  const totals = isRecord(result.data,) && isRecord(result.data.totals,) ? result.data.totals : undefined;
  if (totals === undefined) {
    return check("queue", "stats", "warn", "unexpected stats response shape",);
  }

  const runs = asNumber(totals.runs,);
  const failures = asNumber(totals.failures,);
  const cost = asNumber(totals.costUsd,);
  const tokensIn = asNumber(totals.tokensIn,);
  const tokensOut = asNumber(totals.tokensOut,);
  const parts: string[] = [];
  if (runs !== undefined) { parts.push(`runs ${runs}`,); }
  if (failures !== undefined) { parts.push(`failures ${failures}`,); }
  if (cost !== undefined) { parts.push(`cost $${cost.toFixed(4,)}`,); }
  if (tokensIn !== undefined || tokensOut !== undefined) {
    parts.push(`tokens ${tokensIn ?? "-"}/${tokensOut ?? "-"}`,);
  }

  if (parts.length === 0) { return check("queue", "stats", "warn", "stats totals missing",); }
  const status = failures !== undefined && failures > 0 ? "warn" : "ok";
  return check("queue", "stats", status, parts.join(", ",),);
}

interface RunDigest {
  runId: string;
  result: string;
  taskType: string;
  durationMs: number | undefined;
  error: string | undefined;
}

function runDigest(row: Record<string, unknown>,): RunDigest {
  return {
    runId: typeof row.runId === "string" ? row.runId : "?",
    result: typeof row.result === "string" ? row.result : "?",
    taskType: typeof row.taskType === "string" ? row.taskType : "?",
    durationMs: asNumber(row.durationMs,),
    error: typeof row.error === "string" ? row.error : undefined,
  };
}

function runLabel(run: RunDigest,): string {
  const duration = run.durationMs !== undefined ? ` ${run.durationMs}ms` : "";
  return `${run.runId} ${run.result} ${run.taskType}${duration}`;
}

function runError(run: RunDigest,): string {
  if (run.error === undefined || run.error === "") { return ""; }
  return ` - ${run.error.slice(0, MAX_ERROR_CHARS,)}`;
}

export function runsCheck(result: HeadlessResult<unknown>,): HarnessDoctorCheck {
  if (!result.ok) { return httpFailure("queue", "last-run", result,); }
  const items = recordsFrom(result.data, "items",);
  if (items === undefined) {
    return check("queue", "last-run", "warn", "unexpected runs response shape",);
  }

  if (items.length === 0) { return check("queue", "last-run", "skipped", "no harness runs recorded",); }

  const digests = items.map(runDigest,);
  const last = digests[0]!;
  const failure = digests.find((run,) => run.result !== "ok");
  if (last.result !== "ok") {
    return check("queue", "last-run", "warn", `last run failed: ${runLabel(last,)}${runError(last,)}`,);
  }

  if (failure !== undefined) {
    return check(
      "queue",
      "last-run",
      "warn",
      `last run ok: ${runLabel(last,)}; most recent failure: ${runLabel(failure,)}${runError(failure,)}`,
    );
  }

  return check(
    "queue",
    "last-run",
    "ok",
    `last run ok: ${runLabel(last,)}; no failures in ${items.length} recent run(s)`,
  );
}
