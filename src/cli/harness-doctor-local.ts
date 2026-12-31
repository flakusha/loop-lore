// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Local readiness probes for `lolo harness doctor` (no server dependency). */
import { spawnSync, } from "node:child_process";
import { readFileSync, statfsSync, statSync, } from "node:fs";
import { isAbsolute, join, relative, } from "node:path";

import { getExecLogPath, } from "../harness/exec-log";
import { asNumber, isRecord, safeJsonParse, toErrorMessage, } from "../utils";
import {
  check,
  CHECK_REPORT_RELATIVE,
  type HarnessDoctorCheck,
  type HarnessDoctorCommandResult,
  type HarnessDoctorCommandRunner,
  type HarnessDoctorFsStats,
  type HarnessDoctorOptions,
  redactDoctorText,
} from "./harness-doctor-types";

const GPG_LIST_TIMEOUT_MS = 2_000;
const GPG_SIGN_TIMEOUT_MS = 3_000;
const GIB = 2 ** 30;
const MIN_DISK_FLOOR_BYTES = 10 * GIB;
const EXEC_LOG_STALE_MS = 7 * 24 * 60 * 60 * 1000;

function displayPath(target: string, cwd: string,): string {
  const rel = relative(cwd, target,);
  if (rel !== "" && !rel.startsWith("..",) && !isAbsolute(rel,)) { return rel; }
  return target;
}

function countPart(label: string, value: unknown,): string | undefined {
  const n = asNumber(value,);
  return n === undefined ? undefined : `${label} ${n}`;
}

function checkReportProbe(options: HarnessDoctorOptions, cwd: string,): HarnessDoctorCheck {
  const reportPath = options.checkReportPath ?? join(cwd, CHECK_REPORT_RELATIVE,);
  const display = displayPath(reportPath, cwd,);
  let raw: string;
  try {
    raw = readFileSync(reportPath, "utf8",);
  } catch (error: unknown) {
    const code = isRecord(error,) ? error.code : undefined;
    if (code === "ENOENT") {
      return check("local", "check-report", "skipped", `no check report at ${display} (run bun run check)`,);
    }

    return check(
      "local",
      "check-report",
      "warn",
      `check report unreadable at ${display}: ${toErrorMessage(error,)}`,
    );
  }

  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok || !isRecord(parsed.value,)) {
    return check("local", "check-report", "warn", `check report at ${display} is not valid JSON`,);
  }

  const report = parsed.value;
  const summary = isRecord(report.summary,) ? report.summary : undefined;
  const counts = [
    countPart("total", summary?.total,),
    countPart("passed", summary?.passed,),
    countPart("failed", summary?.failed,),
    countPart("skipped", summary?.skipped,),
    countPart("advisory", summary?.advisory,),
  ].filter((part,): part is string => part !== undefined);

  const failedCount = asNumber(summary?.failed,);
  const exitCode = asNumber(report.exitCode,);
  const failedRun = report.passed === false || (failedCount !== undefined && failedCount > 0) ||
    (exitCode !== undefined && exitCode !== 0);

  const generatedAt = typeof report.generatedAt === "string" ? report.generatedAt : undefined;
  const parts = [
    `${display}: ${failedRun ? "failed" : "passed"}`,
    counts.length > 0 ? counts.join(", ",) : "no summary counts",
  ];

  if (generatedAt !== undefined) { parts.push(`generated ${generatedAt}`,); }
  const noVerdict = report.passed === undefined && counts.length === 0;
  const status = failedRun || noVerdict ? "warn" : "ok";
  return check("local", "check-report", status, parts.join("; ",),);
}

function defaultRunner(
  command: string,
  args: string[],
  options: { input?: string; timeoutMs?: number } = {},
): HarnessDoctorCommandResult {
  const result = spawnSync(command, args, {
    input: options.input ?? "",
    encoding: "utf8",
    timeout: options.timeoutMs ?? 2_000,
    stdio: ["pipe", "pipe", "pipe",],
  },);

  return {
    code: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    ...(result.error !== undefined ? { spawnError: result.error.message, } : {}),
  };
}

function secretKeyId(stdout: string,): string | undefined {
  for (const line of stdout.split("\n",)) {
    if (!line.startsWith("sec:",)) { continue; }
    const id = line.split(":",)[4];
    if (typeof id === "string" && id.length > 0) { return id; }
  }

  return undefined;
}

function runGpg(
  runner: HarnessDoctorCommandRunner,
  args: string[],
  options: { input?: string; timeoutMs: number },
): HarnessDoctorCommandResult | undefined {
  try {
    return runner("gpg", args, options,);
  } catch {
    return undefined;
  }
}

function gpgProbe(options: HarnessDoctorOptions,): HarnessDoctorCheck {
  const runner = options.runner ?? defaultRunner;
  const list = runGpg(runner, ["--batch", "--no-tty", "--with-colons", "--list-secret-keys",], {
    timeoutMs: GPG_LIST_TIMEOUT_MS,
  },);

  if (list === undefined) { return check("local", "gpg", "warn", "gpg probe could not be started",); }
  if (list.spawnError !== undefined) {
    const missing = /ENOENT|not found/i.test(list.spawnError,);
    return check(
      "local",
      "gpg",
      missing ? "skipped" : "warn",
      missing ? "gpg not installed" : `gpg probe failed: ${redactDoctorText(list.spawnError,)}`,
    );
  }

  if (list.code !== 0) {
    if (/no secret keys|no secret key/i.test(list.stderr,)) {
      return check("local", "gpg", "skipped", "no secret key configured",);
    }

    return check("local", "gpg", "warn", `gpg unavailable (exit ${list.code ?? "signal"})`,);
  }

  const keyId = secretKeyId(list.stdout,);
  if (keyId === undefined) { return check("local", "gpg", "skipped", "no secret key configured",); }

  const signed = runGpg(
    runner,
    ["--batch", "--no-tty", "--pinentry-mode", "error", "--local-user", keyId, "--detach-sign", "--output", "-",],
    { input: "", timeoutMs: GPG_SIGN_TIMEOUT_MS, },
  );

  if (signed === undefined || signed.spawnError !== undefined) {
    return check("local", "gpg", "warn", "gpg signing probe could not start",);
  }

  if (signed.code === 0) {
    return check("local", "gpg", "ok", "signing key warm (passphrase cached or none required)",);
  }

  if (/pinentry|inappropriate ioctl|passphrase/i.test(signed.stderr,)) {
    return check("local", "gpg", "warn", "signing key cold (pinentry required)",);
  }

  return check("local", "gpg", "warn", `signing probe failed (exit ${signed.code ?? "signal"})`,);
}

function humanGiB(bytes: number,): string {
  return `${(bytes / GIB).toFixed(1,)} GiB`;
}

function diskProbe(options: HarnessDoctorOptions, cwd: string,): HarnessDoctorCheck {
  let stats: HarnessDoctorFsStats;
  try {
    stats = options.statfs !== undefined ? options.statfs(cwd,) : statfsSync(cwd,);
  } catch (error: unknown) {
    return check("local", "disk", "skipped", `disk free unavailable: ${toErrorMessage(error,)}`,);
  }

  const bsize = asNumber(stats.bsize,);
  const blocks = asNumber(stats.blocks,);
  const bavail = asNumber(stats.bavail,) ?? asNumber(stats.bfree,);
  if (bsize === undefined || blocks === undefined || bavail === undefined) {
    return check("local", "disk", "skipped", "disk free unavailable: invalid statfs result",);
  }

  const totalBytes = blocks * bsize;
  const freeBytes = bavail * bsize;
  const floor = options.diskFloorBytes ?? Math.max(MIN_DISK_FLOOR_BYTES, Math.floor(totalBytes * 0.1,),);
  const detail = `free ${humanGiB(freeBytes,)} of ${humanGiB(totalBytes,)} (floor ${humanGiB(floor,)}) at ${
    displayPath(cwd, cwd,)
  }`;

  return check("local", "disk", freeBytes >= floor ? "ok" : "fail", detail,);
}

function formatAge(ms: number,): string {
  const minutes = Math.floor(ms / 60_000,);
  if (minutes < 1) { return "<1m"; }
  if (minutes < 60) { return `${minutes}m`; }
  const hours = Math.floor(minutes / 60,);
  if (hours < 48) { return `${hours}h`; }
  return `${Math.floor(hours / 24,)}d`;
}

function execLogProbe(options: HarnessDoctorOptions, cwd: string,): HarnessDoctorCheck {
  let path: string | null;
  if (options.execLogPath !== undefined) {
    path = options.execLogPath;
  } else {
    try {
      path = getExecLogPath();
    } catch {
      path = null;
    }
  }

  if (path === null) { return check("local", "exec-log", "skipped", "no instance exec log resolved",); }

  const display = displayPath(path, cwd,);
  let info: { size: number; mtimeMs: number };
  try {
    const stats = statSync(path,);
    info = { size: stats.size, mtimeMs: stats.mtimeMs, };
  } catch (error: unknown) {
    const code = isRecord(error,) ? error.code : undefined;
    if (code === "ENOENT") {
      return check("local", "exec-log", "skipped", `no harness exec log at ${display}`,);
    }

    return check("local", "exec-log", "warn", `exec log unreadable at ${display}: ${toErrorMessage(error,)}`,);
  }

  const now = options.now?.() ?? Date.now();
  const ageMs = Math.max(0, now - info.mtimeMs,);
  const stale = ageMs > EXEC_LOG_STALE_MS;
  const detail = `exec log present at ${display} (${info.size} bytes, last write ${formatAge(ageMs,)} ago)${
    stale ? " - stale" : ""
  }`;

  return check("local", "exec-log", stale ? "warn" : "ok", detail,);
}

/**
 * Collect the local readiness checks for the working directory.
 * @param options - local probe seams
 * @param cwd - working directory (already resolved)
 * @returns local checks in check-report/gpg/disk/exec-log order
 */
export function collectHarnessLocalChecks(
  options: HarnessDoctorOptions,
  cwd: string,
): HarnessDoctorCheck[] {
  return [
    checkReportProbe(options, cwd,),
    gpgProbe(options,),
    diskProbe(options, cwd,),
    execLogProbe(options, cwd,),
  ];
}
