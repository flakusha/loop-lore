// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness exec log — read side.
 *
 * Every query reads a bounded window from the END of the JSONL rather than
 * loading the file whole: the log is append-only and grows without bound, and
 * a dashboard endpoint must not turn a long-running process into an OOM.
 *
 * ponytail: when a valid `executions.idx` sidecar exists, the window starts at
 * the record {@link MAX_LINES} from the end instead of {@link READ_WINDOW_BYTES}
 * from the end. Rotated gzip shards are read newest-first through the same
 * bounds (hot tail + shards form one logical log), so results stay identical
 * before and after rotation. A SQLite mirror remains a non-goal.
 */
import { basename, dirname, join, } from "node:path";
import { getExecLogPath, } from "./exec-log";
import { sidecarFilename, } from "./jsonl-rotation";
import { readHotLines, readRotatedLines, } from "./jsonl-rotation-read";
import { rollupStats, } from "./stats";
import {
  deserializeRun,
  type HarnessRunFilter,
  type HarnessRunRecord,
  type HarnessStats,
} from "./types";

/**
 * Hard ceiling on lines parsed per query. Records are collected from the tail,
 * so this is the newest-N cap, not a scan depth.
 */
export const MAX_LINES = 20_000;

/**
 * Hard ceiling on BYTES read from the end of the log by the fallback tail
 * scan. A valid sidecar removes this cap and bounds the read by MAX_LINES
 * records instead, so this is not the memory bound for indexed logs.
 */
export const READ_WINDOW_BYTES = 4 * 1024 * 1024;

/** Default page size for listRuns. */
export const DEFAULT_LIMIT = 50;

/** Upper bound on a caller-supplied limit, so `?limit=999999` is not an OOM. */
const MAX_LIMIT = 500;
/**
 * Matches a record against every supplied filter field (AND semantics).
 * @param record - the parsed run record to test
 * @param filter - the caller's filters; undefined fields are ignored
 * @returns true when the record satisfies every supplied filter.
 */
function matches(record: HarnessRunRecord, filter: HarnessRunFilter,): boolean {
  if (filter.taskType !== undefined && record.taskType !== filter.taskType) { return false; }
  if (filter.result !== undefined && record.result !== filter.result) { return false; }
  if (filter.task !== undefined && record.task !== filter.task) { return false; }
  if (filter.model !== undefined && record.model !== filter.model) { return false; }
  // Exact match: a run recorded without a profile (internal dispatches, legacy
  // lines) is excluded by any profile filter rather than treated as one of them.
  if (filter.profile !== undefined && record.profile !== filter.profile) { return false; }
  // Exact match, like every other filter: a turn id is opaque, so a prefix or
  // path query over it would be guesswork that quietly returns a partial turn.
  if (filter.turnId !== undefined && record.turnId !== filter.turnId) { return false; }
  return true;
}

/**
 * Stream up to {@link MAX_LINES} records from the tail of the logical log,
 * newest first: fresh hot tail + sealed shards, or the legacy single file.
 * @returns Parsed records, newest first. Empty when the log is missing.
 */
async function streamNewestFirst(): Promise<HarnessRunRecord[]> {
  const path = getExecLogPath();
  if (path === null) { return []; }
  const dir = dirname(path,);
  const lines = await readRotatedLines(dir, "executions", MAX_LINES, READ_WINDOW_BYTES,) ??
    await readHotLines(path, join(dir, sidecarFilename(basename(path,),),), MAX_LINES, READ_WINDOW_BYTES,);

  const out: HarnessRunRecord[] = [];
  for (const line of lines) {
    const record = deserializeRun(line,);
    if (record !== null) { out.push(record,); }
  }

  return out;
}

/**
 * List runs, newest first.
 * @param filter - optional taskType / result / task / model filters (AND).
 * @param limit - max rows returned (default 50, hard-capped at 500).
 * @returns Matching runs, newest first.
 */
export async function listRuns(
  filter: HarnessRunFilter = {},
  limit: number = DEFAULT_LIMIT,
): Promise<HarnessRunRecord[]> {
  const capped = Math.max(1, Math.min(Math.trunc(limit,) || DEFAULT_LIMIT, MAX_LIMIT,),);
  const all = await streamNewestFirst();
  const out: HarnessRunRecord[] = [];
  for (const record of all) {
    if (!matches(record, filter,)) { continue; }
    out.push(record,);
    if (out.length >= capped) { break; }
  }

  return out;
}

/**
 * Fetch one run by id.
 * @param runId - the `run_id` from the JSONL.
 * @returns The record, or null when it is not in the scanned window.
 */
export async function getRun(runId: string,): Promise<HarnessRunRecord | null> {
  const all = await streamNewestFirst();
  return all.find((r,) => r.runId === runId) ?? null;
}

/**
 * Roll up the scanned window into totals + per-model / per-task-type / per-pattern
 * counts and tooling-gap counts. Pure math over the same bounded stream as the
 * list endpoint, so the two always agree on what "recent" means.
 * @returns The stats payload; all-zero when the log is missing or empty.
 */
export async function stats(): Promise<HarnessStats> {
  return rollupStats(await streamNewestFirst(),);
}
