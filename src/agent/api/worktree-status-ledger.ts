// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only lifecycle evidence collectors: finalize lock + waiter queue,
 * `.ledger.jsonl` tail, and the last `.tmp/check-report*.json` digest.
 * Every path is canonicalised + confined to the repo/worktree root first.
 */
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { join, relative, resolve, } from "node:path";
import { readConfiguredTreeDir, } from "../../integrations/harness/repo-access/worktree-roots";
import { asNumber, asRecord, asString, safeJsonParse, } from "../../utils";
import { canonicalReal, isPathInside, } from "./worktree-status-git";
import type { CheckReportDigest, } from "./worktree-status-types";

export interface FinalizeLockInfo {
  lockAlive: boolean;
  pid: number | null;
  queued: number;
  queuedPids: number[];
}

export interface LedgerLine {
  ts: string | null;
  pid: number | null;
  agent: string | null;
  cmd: string | null;
  branch: string | null;
  msg: string | null;
  state: string | null;
  seq: number | null;
  run: string | null;
}

export interface LedgerReadResult {
  present: boolean;
  records: LedgerLine[];
  files: string[];
}

/** Default liveness probe for a lock/ledger pid. */
export function defaultPidAlive(pid: number,): boolean {
  if (!Number.isInteger(pid,) || pid <= 0) { return false; }
  try {
    process.kill(pid, 0,);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Read the repo-wide finalize lock + its queued waiter pids. */
export function readFinalizeLock(
  canonicalRepoRoot: string,
  isPidAlive: (pid: number,) => boolean = defaultPidAlive,
): FinalizeLockInfo {
  const lockPath = join(canonicalRepoRoot, ".worktree-finalize.lock",);
  let pid: number | null = null;
  let lockAlive = false;
  try {
    const stat = lstatSync(lockPath,);
    if (stat.isFile() && stat.size <= 64) {
      const parsed = /^\s*(\d+)\s*$/.exec(readFileSync(lockPath, "utf8",),);
      if (parsed?.[1]) {
        pid = Number(parsed[1],);
        lockAlive = isPidAlive(pid,);
      }
    }
  } catch {
    // no lock file
  }

  const queuedPids: number[] = [];
  try {
    const queueDir = `${lockPath}.queue`;
    if (lstatSync(queueDir,).isDirectory()) {
      for (const name of readdirSync(queueDir,)) {
        const match = /^\d{6}-(\d+)$/.exec(name,);
        if (!match?.[1]) { continue; }
        const queued = Number(match[1],);
        if (isPidAlive(queued,)) { queuedPids.push(queued,); }
      }
    }
  } catch {
    // no queue dir
  }

  return { lockAlive, pid, queued: queuedPids.length, queuedPids, };
}

const LEDGER_TAIL_BYTES = 256 * 1024;

/** Read at most `capBytes` from the tail of a regular file. */
function readTailText(file: string, capBytes: number,): string | null {
  try {
    const stat = lstatSync(file,);
    if (!stat.isFile()) { return null; }
    const length = Math.min(stat.size, capBytes,);
    const offset = Math.max(0, stat.size - length,);
    const buffer = Buffer.alloc(length,);
    const fd = openSync(file, "r",);
    try {
      const read = readSync(fd, buffer, 0, length, offset,);
      const text = buffer.subarray(0, read,).toString("utf8",);
      if (offset === 0) { return text; }
      const newline = text.indexOf("\n",);
      return newline === -1 ? "" : text.slice(newline + 1,);
    } finally {
      closeSync(fd,);
    }
  } catch {
    return null;
  }
}

/** Parse one JSONL ledger record into the narrow safe shape. */
export function parseLedgerLine(line: string,): LedgerLine | null {
  const parsed = safeJsonParse<unknown>(line,);
  if (!parsed.ok) { return null; }
  const row = asRecord(parsed.value,);
  if (!row) { return null; }
  return {
    ts: asString(row.ts,) ?? null,
    pid: asNumber(row.pid,) ?? null,
    agent: asString(row.agent,) ?? null,
    cmd: asString(row.cmd,) ?? null,
    branch: asString(row.branch,) ?? null,
    msg: asString(row.msg,) ?? null,
    state: asString(row.state,) ?? null,
    seq: asNumber(row.seq,) ?? null,
    run: asString(row.run,) ?? null,
  };
}

/** Read `[paths] ledger_dir` from giwt.toml when the path stays local. */
function readConfiguredLedgerDir(repoRoot: string,): string | undefined {
  try {
    const text = readFileSync(join(repoRoot, "giwt.toml",), "utf8",);
    let inPaths = false;
    for (const raw of text.split("\n",)) {
      const line = raw.trim();
      if (line.startsWith("[",)) {
        inPaths = line === "[paths]";
        continue;
      }

      if (!inPaths) { continue; }
      const match = /^ledger_dir\s*=\s*"([^"]+)"/.exec(line,);
      if (!match?.[1]) { continue; }
      const candidate = match[1];
      const segs = candidate.split(/[\\/]/,);
      const sibling = segs.length === 2 && segs[0] === ".." && segs[1] !== "" && segs[1] !== "." &&
        segs[1] !== "..";

      const plain = !segs.includes("..",) && segs.every((seg,) => seg !== "");
      return !candidate.startsWith("/",) && (sibling || plain) ? candidate : undefined;
    }
  } catch {
    // absent giwt.toml: default ledger dir
  }

  return undefined;
}

/** Read the configured (+ legacy tree/) ledger tail, confined to repoRoot. */
export function readLedger(
  canonicalRepoRoot: string,
  opts: { ledgerDir?: string; treeDir?: string; limitLines?: number } = {},
): LedgerReadResult {
  const treeDir = opts.treeDir ?? readConfiguredTreeDir(canonicalRepoRoot,);
  const configured = opts.ledgerDir ?? process.env.GIWT_LEDGER_DIR ?? readConfiguredLedgerDir(canonicalRepoRoot,) ??
    treeDir;

  const candidates = [resolve(canonicalRepoRoot, configured, ".ledger.jsonl",),];
  const legacy = resolve(canonicalRepoRoot, "tree", ".ledger.jsonl",);
  if (!candidates.includes(legacy,)) { candidates.push(legacy,); }
  const records: LedgerLine[] = [];
  const files: string[] = [];
  for (const candidate of candidates) {
    const canonical = canonicalReal(candidate,);
    if (canonical === null || !isPathInside(canonicalRepoRoot, canonical,)) { continue; }
    const text = readTailText(canonical, LEDGER_TAIL_BYTES,);
    if (text === null) { continue; }
    files.push(canonical,);
    for (const line of text.split("\n",)) {
      if (line.trim() === "") { continue; }
      const record = parseLedgerLine(line,);
      if (record) { records.push(record,); }
    }
  }

  records.sort((a, b,) => (a.seq ?? -1) - (b.seq ?? -1));
  return { present: files.length > 0, records: records.slice(-(opts.limitLines ?? 500),), files, };
}

/** Newest valid check report digest, confined under the worktree root. */
export function readCheckReport(canonicalWt: string, limitBytes = 8 * 1024 * 1024,): CheckReportDigest | null {
  const tmpDir = join(canonicalWt, ".tmp",);
  let names: string[];
  try {
    const canonicalTmp = canonicalReal(tmpDir,);
    if (canonicalTmp === null || !isPathInside(canonicalWt, canonicalTmp,)) { return null; }
    names = readdirSync(tmpDir,).filter((name,) =>
      name === "check-report.json" || /^check-report-[A-Za-z0-9._-]+\.json$/.test(name,)
    );
  } catch {
    return null;
  }

  let chosen: { name: string; rank: number } | null = null;
  for (const name of names) {
    try {
      const file = join(tmpDir, name,);
      const stat = statSync(file,);
      if (!stat.isFile() || stat.size > limitBytes) { continue; }
      const real = canonicalReal(file,);
      if (real === null || !isPathInside(canonicalWt, real,)) { continue; }
      const rank = name === "check-report.json" ? Number.MAX_SAFE_INTEGER : stat.mtimeMs;
      if (chosen === null || rank > chosen.rank) { chosen = { name, rank, }; }
    } catch {
      // unreadable candidate: skip
    }
  }

  if (chosen === null) { return null; }
  const file = join(tmpDir, chosen.name,);
  let row: Record<string, unknown> = {};
  try {
    const parsed = safeJsonParse<unknown>(readFileSync(file, "utf8",),);
    if (parsed.ok) { row = asRecord(parsed.value,) ?? {}; }
  } catch {
    row = {};
  }

  const summary = asRecord(row.summary,);
  return {
    pointer: relative(canonicalWt, file,).replaceAll("\\", "/",),
    generatedAt: asString(row.generatedAt,) ?? null,
    passed: typeof row.passed === "boolean" ? row.passed : null,
    exitCode: asNumber(row.exitCode,) ?? null,
    runId: asString(row.runId,) ?? null,
    branch: asString(row.branch,) ?? null,
    gitHead: asString(row.gitHead,) ?? null,
    summary: summary === undefined
      ? null
      : {
        total: asNumber(summary.total,) ?? 0,
        passed: asNumber(summary.passed,) ?? 0,
        failed: asNumber(summary.failed,) ?? 0,
        skipped: asNumber(summary.skipped,) ?? 0,
        advisory: asNumber(summary.advisory,) ?? 0,
        durationMs: asNumber(summary.durationMs,) ?? null,
      },
  };
}
