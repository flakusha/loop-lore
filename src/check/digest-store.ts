// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Persistence and lookup for bounded check report digests.
 *
 * Each worktree owns `<worktree>/.tmp/check-digests.json`, a bounded spool
 * keyed by run id with a latest pointer. When the spool is absent, reads fall
 * back to existing `.tmp/check-report*.json` files and derive the digest.
 */

// oxlint-disable-next-line import/no-nodejs-modules
import { mkdirSync, readFileSync, renameSync, writeFileSync, } from "node:fs";
// oxlint-disable-next-line import/no-nodejs-modules
import path from "node:path";
import { isRecord, safeJsonParse, safeJsonStringify, } from "../utils";
import {
  buildCheckDigest,
  CHECK_DIGEST_KIND,
  CHECK_DIGEST_SCHEMA_VERSION,
  type CheckDigest,
} from "./digest";

export const CHECK_DIGEST_MAX_ENTRIES = 20;
export const CHECK_DIGEST_FILENAME = "check-digests.json";

export type CheckDigestLookupResult =
  | { status: "ok"; digest: CheckDigest }
  | { status: "not_found"; reason: string }
  | { status: "corrupt"; reason: string };

interface CheckDigestSpool {
  schemaVersion: 1;
  latestRunId: string | null;
  digests: CheckDigest[];
}

function isStringArray(value: unknown,): value is string[] {
  return Array.isArray(value,) && value.every((item,) => typeof item === "string");
}

function isCheckDigest(value: unknown,): value is CheckDigest {
  if (
    !isRecord(value,) || value.schemaVersion !== CHECK_DIGEST_SCHEMA_VERSION ||
    value.kind !== CHECK_DIGEST_KIND
  ) {
    return false;
  }

  if (value.status !== "passed" && value.status !== "failed") { return false; }
  if (!isRecord(value.source,) || !isRecord(value.counts,)) { return false; }
  for (const key of ["total", "passed", "skipped", "advisory", "failed",] as const) {
    const count = value.counts[key];
    if (typeof count !== "number" || !Number.isInteger(count,) || count < 0) { return false; }
  }

  if (!isStringArray(value.failedGateIds,) || !isStringArray(value.advisoryFailures,)) { return false; }
  if (typeof value.truncated !== "boolean" || !Array.isArray(value.failedGates,)) { return false; }
  return value.failedGates.every((gate,) =>
    isRecord(gate,) && typeof gate.name === "string" && typeof gate.diagnostic === "string" &&
    (gate.status === "failed" || gate.status === "timed_out")
  );
}

function isSpool(value: unknown,): value is CheckDigestSpool {
  if (!isRecord(value,)) { return false; }
  if (value.schemaVersion !== CHECK_DIGEST_SCHEMA_VERSION) { return false; }
  if (value.latestRunId !== null && typeof value.latestRunId !== "string") { return false; }
  if (!Array.isArray(value.digests,)) { return false; }
  return value.digests.every(isCheckDigest,);
}

/** Path of the bounded digest spool inside one worktree. */
export function digestSpoolPath(worktreePath: string,): string {
  return path.join(path.resolve(worktreePath,), ".tmp", CHECK_DIGEST_FILENAME,);
}

/**
 * Upsert one digest into the worktree's bounded spool (newest first, retention
 * capped at `CHECK_DIGEST_MAX_ENTRIES`). Atomic temp + rename replacement.
 * @throws when the spool cannot be serialized or written.
 */
export function persistCheckDigest(worktreePath: string, digest: CheckDigest,): void {
  const file = digestSpoolPath(worktreePath,);
  const dir = path.dirname(file,);
  mkdirSync(dir, { recursive: true, },);

  let existing: CheckDigestSpool | null = null;
  try {
    const parsed = safeJsonParse<unknown>(readFileSync(file, "utf8",),);
    if (parsed.ok && isSpool(parsed.value,)) { existing = parsed.value; }
  } catch {
    // Missing or unreadable spool: replace with a fresh bounded spool.
  }

  const runId = digest.source.runId;
  const others = (existing?.digests ?? []).filter((entry,) =>
    runId === null ? entry.source.runId !== null : entry.source.runId !== runId
  );

  const spool: CheckDigestSpool = {
    schemaVersion: CHECK_DIGEST_SCHEMA_VERSION,
    latestRunId: runId,
    digests: [digest, ...others,].slice(0, CHECK_DIGEST_MAX_ENTRIES,),
  };

  const serialized = safeJsonStringify(spool, 2,);
  if (!serialized.ok) { throw serialized.error; }
  const tmp = path.join(
    dir,
    `.${CHECK_DIGEST_FILENAME}.${process.pid}.${Math.random().toString(36,).slice(2,)}.tmp`,
  );

  writeFileSync(tmp, `${serialized.value}\n`, "utf8",);
  renameSync(tmp, file,);
}

function lookupReportFallback(
  worktreePath: string,
  selector: { runId?: string },
): CheckDigestLookupResult {
  const dir = path.join(path.resolve(worktreePath,), ".tmp",);
  const runId = selector.runId;
  if (runId !== undefined && (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(runId,) || runId.includes("..",))) {
    return { status: "not_found", reason: "unknown run id", };
  }

  const reportFile = runId === undefined
    ? path.join(dir, "check-report.json",)
    : path.join(dir, `check-report-${runId}.json`,);

  let text: string;
  try {
    text = readFileSync(reportFile, "utf8",);
  } catch {
    return {
      status: "not_found",
      reason: runId === undefined ? "no check report digest persisted" : `run ${runId} not found or expired`,
    };
  }

  const parsed = safeJsonParse<unknown>(text,);
  if (!parsed.ok) {
    return { status: "corrupt", reason: "check report is not valid JSON", };
  }

  const built = buildCheckDigest(parsed.value,);
  if (!built.ok) { return { status: "corrupt", reason: built.error, }; }
  if (runId !== undefined && built.digest.source.runId !== runId) {
    return { status: "not_found", reason: `run ${runId} not found`, };
  }

  return { status: "ok", digest: built.digest, };
}

/**
 * Read a persisted digest for a worktree: by exact run id or latest.
 * Prefers the bounded digest spool and falls back to existing report files.
 * @param worktreePath - absolute worktree path from the caller's DB row
 * @param selector - `runId` for an exact run, omitted for latest
 */
export function readPersistedDigest(
  worktreePath: string,
  selector: { runId?: string } = {},
): CheckDigestLookupResult {
  const file = digestSpoolPath(worktreePath,);
  let spoolText: string | null = null;
  try {
    spoolText = readFileSync(file, "utf8",);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      return { status: "corrupt", reason: "digest spool is unreadable", };
    }
  }

  if (spoolText !== null) {
    const parsed = safeJsonParse<unknown>(spoolText,);
    if (!parsed.ok) {
      return { status: "corrupt", reason: "digest spool is not valid JSON", };
    }

    if (!isSpool(parsed.value,)) {
      return { status: "corrupt", reason: "digest spool has an invalid shape", };
    }

    const spool = parsed.value;
    if (selector.runId !== undefined) {
      const match = spool.digests.find((digest,) => digest.source.runId === selector.runId);
      if (match) { return { status: "ok", digest: match, }; }
    } else {
      const latest = spool.latestRunId === null
        ? undefined
        : spool.digests.find((digest,) => digest.source.runId === spool.latestRunId);

      const chosen = latest ?? spool.digests[0];
      if (chosen) { return { status: "ok", digest: chosen, }; }
    }
  }

  return lookupReportFallback(worktreePath, selector,);
}
