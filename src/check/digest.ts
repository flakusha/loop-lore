// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounded per-run digest of `.tmp/check-report.json`.
 *
 * The digest keeps only the facts an operator or agent needs to decide what a
 * run did: the five counts (skipped and advisory kept distinct from hard
 * failures), the hard-failed gate ids with one sanitized diagnostic each, and
 * source provenance. Persistence/lookup lives in `digest-store.ts`.
 */

// oxlint-disable-next-line import/no-nodejs-modules
import path from "node:path";
import { isRecord, } from "../utils";

export const CHECK_DIGEST_SCHEMA_VERSION = 1;
export const CHECK_DIGEST_KIND = "check-report-digest";
export const CHECK_DIGEST_MAX_DIAGNOSTIC_CHARS = 512;
export const CHECK_DIGEST_MAX_LISTED_GATES = 50;

/** Provenance of the run the digest describes. */
export interface CheckDigestSource {
  worktree: string | null;
  branch: string | null;
  head: string | null;
  gitDirty: boolean;
  runId: string | null;
  reportedAt: string | null;
}

/** Counts preserve skipped and advisory states separately from hard failures. */
export interface CheckDigestCounts {
  total: number;
  passed: number;
  skipped: number;
  advisory: number;
  failed: number;
}

/** One hard-failed gate with its first bounded diagnostic line. */
export interface CheckDigestFailedGate {
  name: string;
  status: "failed" | "timed_out";
  exitCode: number | null;
  durationMs: number | null;
  diagnostic: string;
}

/** Stable, bounded summary of one check run. */
export interface CheckDigest {
  schemaVersion: 1;
  kind: "check-report-digest";
  status: "passed" | "failed";
  source: CheckDigestSource;
  counts: CheckDigestCounts;
  failedGateIds: string[];
  failedGates: CheckDigestFailedGate[];
  advisoryFailures: string[];
  truncated: boolean;
}

export type CheckDigestBuildResult =
  | { ok: true; digest: CheckDigest }
  | { ok: false; code: "corrupt"; error: string };

type Row = Record<string, unknown>;

function stripAnsiAndControls(input: string,): string {
  return input
    .replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/g, " ",)
    .replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, " ",)
    .replace(/\u001B[@-_]/g, " ",)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, " ",);
}

/** Redact bearer/header/JSON/key-value/prefix-shaped secrets from one line. */
export function redactSecrets(input: string,): string {
  return input
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, "$1 [REDACTED]",)
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+):[^/\s@]+@/gi, "$1:[REDACTED]@",)
    .replace(
      /("[^"]*(?:api[_-]?key|token|secret|password|passwd|authorization|credential)[^"]*"\s*:\s*")([^"]*)(")/gi,
      "$1[REDACTED]$3",
    )
    .replace(
      /(\b[A-Za-z0-9_.-]*(?:api[_-]?key|token|secret|password|passwd|authorization|credential)[A-Za-z0-9_.-]*\s*[:=]\s*)(["']?)([^\s"',;}\]]+)/gi,
      "$1$2[REDACTED]",
    )
    .replace(/\b(?:llra_|sk-|gh[pousr]_|xox[baprs]-|AKIA)[A-Za-z0-9_-]{6,}\b/g, "[REDACTED]",)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]",);
}

function boundText(text: string, maxChars: number,): string {
  if (text.length <= maxChars) { return text; }
  return `${text.slice(0, maxChars - 1,)}…`;
}

/** Sanitize a short identifier or field; null when absent/empty. */
function sanitizeField(value: unknown, maxChars: number,): string | null {
  if (typeof value !== "string") { return null; }
  const cleaned = redactSecrets(stripAnsiAndControls(value,),).replace(/\s+/g, " ",).trim();
  return cleaned === "" ? null : boundText(cleaned, maxChars,);
}

function nonNegInt(value: unknown,): number | null {
  return typeof value === "number" && Number.isInteger(value,) && value >= 0 ? value : null;
}

function countsFromSummary(summary: Row,): CheckDigestCounts | null {
  const total = nonNegInt(summary.total,);
  const passed = nonNegInt(summary.passed,);
  const skipped = nonNegInt(summary.skipped,);
  const advisory = nonNegInt(summary.advisory,);
  const failed = nonNegInt(summary.failed,);
  if (total === null || passed === null || skipped === null || advisory === null || failed === null) {
    return null;
  }

  return { total, passed, skipped, advisory, failed, };
}

function countsFromChecks(checks: Row[],): CheckDigestCounts {
  const passed = checks.filter((check,) => check.passed === true).length;
  const skipped = checks.filter((check,) => check.skipped === true).length;
  const advisory =
    checks.filter((check,) => check.advisory === true && check.passed !== true && check.skipped !== true).length;

  const failed = Math.max(0, checks.length - passed - skipped - advisory,);
  return { total: checks.length, passed, skipped, advisory, failed, };
}

function isHardFailure(check: Row,): boolean {
  if (check.skipped === true || check.advisory === true) { return false; }
  const exitCode = typeof check.exitCode === "number" ? check.exitCode : 0;
  return check.passed === false || exitCode !== 0;
}

function isAdvisoryFailure(check: Row,): boolean {
  if (check.skipped === true || check.advisory !== true) { return false; }
  const exitCode = typeof check.exitCode === "number" ? check.exitCode : 0;
  return check.passed === false || exitCode !== 0;
}

function firstDiagnostic(check: Row,): string {
  const rawOutput = typeof check.output === "string" ? check.output : "";
  const stripped = stripAnsiAndControls(rawOutput,);
  const line = stripped.split(/\r?\n/,)
    .map((part,) => part.trim())
    .find((part,) => part !== "") ?? "";

  if (line === "") {
    if (check.timedOut === true) { return "timed out"; }
    const exitCode = typeof check.exitCode === "number" ? check.exitCode : null;
    return exitCode !== null && exitCode !== 0 ? `exit code ${exitCode}` : "";
  }

  const cleaned = redactSecrets(line,).replace(/\s+/g, " ",).trim();
  return boundText(cleaned === "" ? line : cleaned, CHECK_DIGEST_MAX_DIAGNOSTIC_CHARS,);
}

function gateName(check: Row,): string {
  return sanitizeField(check.name, 200,) ?? "(unnamed gate)";
}

function sortByName<T extends { name: string },>(items: T[],): T[] {
  return [...items,].sort((a, b,) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function failedEntryFromCheck(check: Row,): CheckDigestFailedGate {
  const exitCode = typeof check.exitCode === "number" && Number.isFinite(check.exitCode,)
    ? Math.trunc(check.exitCode,)
    : null;

  const durationMs = typeof check.durationMs === "number" && Number.isFinite(check.durationMs,)
    ? Math.max(0, check.durationMs,)
    : null;

  return {
    name: gateName(check,),
    status: check.timedOut === true ? "timed_out" : "failed",
    exitCode,
    durationMs,
    diagnostic: firstDiagnostic(check,),
  };
}

function sourceFromReport(report: Row,): CheckDigestSource {
  let worktree = sanitizeField(report.worktreeName, 128,);
  if (worktree === null && typeof report.cwd === "string" && report.cwd.trim() !== "") {
    const base = path.basename(stripAnsiAndControls(report.cwd,).trim(),);
    worktree = sanitizeField(base === "." || base === path.sep ? null : base, 128,);
  }

  return {
    worktree,
    branch: sanitizeField(report.branch, 128,),
    head: sanitizeField(report.gitHead, 64,),
    gitDirty: report.gitDirty === true,
    runId: sanitizeField(report.runId, 128,),
    reportedAt: sanitizeField(report.generatedAt, 64,),
  };
}

function resolvedStatus(report: Row, counts: CheckDigestCounts,): "passed" | "failed" {
  if (counts.failed > 0) { return "failed"; }
  if (report.passed === true) { return "passed"; }
  if (report.passed === false) { return "failed"; }
  if (typeof report.exitCode === "number") { return report.exitCode === 0 ? "passed" : "failed"; }
  return "passed";
}

/**
 * Build a digest from a parsed `.tmp/check-report.json` payload.
 * @param report - parsed report JSON (unknown shape is rejected as corrupt)
 * @returns stable digest or an explicit corrupt verdict (never fabricated zeros)
 */
export function buildCheckDigest(report: unknown,): CheckDigestBuildResult {
  if (!isRecord(report,)) {
    return { ok: false, code: "corrupt", error: "check report is not a JSON object", };
  }

  let checks: Row[] | undefined;
  if (Array.isArray(report.checks,)) {
    const parsedChecks: Row[] = [];
    for (const item of report.checks) {
      if (!isRecord(item,)) {
        return { ok: false, code: "corrupt", error: "check report contains a non-object check entry", };
      }

      parsedChecks.push(item,);
    }

    checks = parsedChecks;
  }

  const summary = isRecord(report.summary,) ? report.summary : undefined;
  const counts = (summary ? countsFromSummary(summary,) : null) ??
    (checks ? countsFromChecks(checks,) : null);

  if (counts === null) {
    return { ok: false, code: "corrupt", error: "check report has neither complete summary counts nor checks", };
  }

  let failedGates: CheckDigestFailedGate[];
  let advisoryFailures: string[] = [];
  if (checks !== undefined) {
    failedGates = sortByName(checks.filter(isHardFailure,).map(failedEntryFromCheck,),);
    advisoryFailures = [...new Set(checks.filter(isAdvisoryFailure,).map(gateName,),),].sort();
  } else {
    const failedNames = summary && Array.isArray(summary.failedGates,)
      ? summary.failedGates.filter((name,): name is string => typeof name === "string")
      : [];

    failedGates = sortByName(
      failedNames.map((name,) => ({
        name: sanitizeField(name, 200,) ?? "(unnamed gate)",
        status: "failed" as const,
        exitCode: null,
        durationMs: null,
        diagnostic: "",
      })),
    );
  }

  const truncated = failedGates.length > CHECK_DIGEST_MAX_LISTED_GATES ||
    advisoryFailures.length > CHECK_DIGEST_MAX_LISTED_GATES;

  failedGates = failedGates.slice(0, CHECK_DIGEST_MAX_LISTED_GATES,);
  advisoryFailures = advisoryFailures.slice(0, CHECK_DIGEST_MAX_LISTED_GATES,);

  return {
    ok: true,
    digest: {
      schemaVersion: CHECK_DIGEST_SCHEMA_VERSION,
      kind: CHECK_DIGEST_KIND,
      status: resolvedStatus(report, counts,),
      source: sourceFromReport(report,),
      counts,
      failedGateIds: failedGates.map((gate,) => gate.name),
      failedGates,
      advisoryFailures,
      truncated,
    },
  };
}

// Text formatting lives in digest-format.ts so this builder stays under budget.
