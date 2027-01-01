// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared types, constants and redaction for `lolo harness doctor`. */
import { homedir, } from "node:os";

import type { HarnessOptions, } from "./harness-client";

/** Default bound for each HTTP readiness probe. */
export const DEFAULT_TIMEOUT_MS = 5_000;
/** Maximum characters kept in any rendered check detail. */
export const MAX_DETAIL_CHARS = 240;
/** Maximum characters of a run error included in the last-run digest. */
export const MAX_ERROR_CHARS = 120;
/** Repo-relative path of the last `bun run check` report. */
export const CHECK_REPORT_RELATIVE = ".tmp/check-report.json";

/** Readiness check statuses; only `fail` makes the command exit nonzero. */
export type HarnessDoctorCheckStatus = "ok" | "warn" | "fail" | "skipped";

/** Output groups rendered in a fixed order. */
export type HarnessDoctorGroup = "runtime" | "profiles" | "usage" | "queue" | "local";

/** One readiness check with a concise, redacted detail line. */
export interface HarnessDoctorCheck {
  group: HarnessDoctorGroup;
  id: string;
  status: HarnessDoctorCheckStatus;
  detail: string;
}

/** Collected readiness report emitted as `{ data }` or grouped text. */
export interface HarnessDoctorReport {
  ok: boolean;
  generatedAt: string;
  checks: HarnessDoctorCheck[];
}

/** Result of one bounded local command (GPG probe seam). */
export interface HarnessDoctorCommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  spawnError?: string;
}

/** Injectable command runner for the GPG warmth probe. */
export type HarnessDoctorCommandRunner = (
  command: string,
  args: string[],
  options?: { input?: string; timeoutMs?: number },
) => HarnessDoctorCommandResult;

/** Filesystem facts consumed by the disk free probe. */
export interface HarnessDoctorFsStats {
  blocks: number;
  bsize: number;
  bfree: number;
  bavail?: number;
}

/** Token/base resolution plus bounded local probe seams. */
export interface HarnessDoctorOptions extends HarnessOptions {
  /** Working directory for local probes (default `process.cwd()`). */
  cwd?: string;
  /** Override the `.tmp/check-report.json` path (tests/fixtures). */
  checkReportPath?: string;
  /** Override the resolved harness exec-log path; `null` skips the probe. */
  execLogPath?: string | null;
  /** Injectable command runner for the GPG warmth probe. */
  runner?: HarnessDoctorCommandRunner;
  /** Injectable statfs for the disk free probe. */
  statfs?: (path: string,) => HarnessDoctorFsStats;
  /** Disk free floor in bytes (default max(10 GiB, 10% of filesystem)). */
  diskFloorBytes?: number;
  /** Clock seam for exec-log freshness. */
  now?: () => number;
}

/** Probe options plus the CLI output contract. */
export interface HarnessDoctorCliOptions extends HarnessDoctorOptions {
  json: boolean;
  write: (text: string,) => void;
}

/**
 * Redact common credential shapes and the user's home directory, then cap the
 * detail so a server error can never flood the terminal or JSON envelope.
 * @param text - raw detail text
 * @returns redacted, length-capped text
 */
export function redactDoctorText(text: string,): string {
  const home = homedir();
  let out = text;
  if (home.length > 1) { out = out.split(home,).join("~",); }
  out = out.replace(/(Bearer\s+)[^\s"',;]+/gi, "$1<redacted>",);
  out = out.replace(
    /\b((?:api[_-]?key|token|secret|password|passphrase|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    "$1<redacted>",
  );

  out = out.replace(
    /\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16})\b/g,
    "<redacted>",
  );

  return out.length > MAX_DETAIL_CHARS ? `${out.slice(0, MAX_DETAIL_CHARS - 3,)}...` : out;
}

/**
 * Build a check entry with redacted detail.
 * @param group - output group
 * @param id - stable check id
 * @param status - readiness status
 * @param detail - raw detail text
 * @returns redacted check
 */
export function check(
  group: HarnessDoctorGroup,
  id: string,
  status: HarnessDoctorCheckStatus,
  detail: string,
): HarnessDoctorCheck {
  return { group, id, status, detail: redactDoctorText(detail,), };
}
