// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 320

/**
 * Repo-root-confined scratch run manifests: root resolution, claim, list and
 * release under `.tmp/runs/<runId>/`.
 *
 * @module scratch-manifest
 */

import { randomUUID, } from "node:crypto";
import fs from "node:fs";
import { dirname, join, relative, resolve, sep, } from "node:path";
import { isRecord, safeJsonParse, safeJsonStringify, } from "../utils";
import { parseExpiryMs, toDate, } from "../utils/date";
import { resolveReal, } from "../utils/realpath-within";
import { isWithinRoot, lstatOrNull, } from "./scratch-inspect";
import {
  type ClaimScratchOptions,
  DEFAULT_SCRATCH_TTL_MS,
  isValidRunId,
  type ScratchClaim,
  type ScratchManifest,
  type ScratchResult,
  type ScratchRunSummary,
} from "./scratch-types";

export function resolveRoot(repoRoot?: string,): ScratchResult<string> {
  const start = resolve(repoRoot ?? process.cwd(),);
  if (repoRoot !== undefined) {
    const real = resolveReal(start,);
    if (real === null) { return { ok: false, error: `repo root cannot be resolved: ${start}`, }; }
    const dirStat = lstatOrNull(real,);
    if (dirStat === null || !dirStat.isDirectory()) {
      return { ok: false, error: `repo root is not a directory: ${start}`, };
    }

    return { ok: true, data: real, };
  }

  let cursor = start;
  while (true) {
    if (lstatOrNull(join(cursor, ".git",),) !== null || lstatOrNull(join(cursor, "package.json",),) !== null) {
      const real = resolveReal(cursor,);
      if (real !== null) { return { ok: true, data: real, }; }
    }

    const parent = dirname(cursor,);
    if (parent === cursor) { break; }
    cursor = parent;
  }

  const real = resolveReal(start,);
  if (real === null) { return { ok: false, error: `cannot resolve working directory: ${start}`, }; }
  return { ok: true, data: real, };
}

function ensureDirWithin(
  repoRoot: string,
  dir: string,
): ScratchResult<string> {
  const rootReal = fs.realpathSync(repoRoot,);
  if (!isWithinRoot(rootReal, resolve(dir,),)) {
    return { ok: false, error: `path escapes repo root: ${dir}`, };
  }

  const rel = relative(rootReal, resolve(dir,),);
  let cursor = rootReal;
  for (const part of rel.split(sep,).filter(Boolean,)) {
    cursor = join(cursor, part,);
    const st = lstatOrNull(cursor,);
    if (st === null) {
      try {
        fs.mkdirSync(cursor,);
      } catch (error: unknown) {
        return {
          ok: false,
          error: `cannot create ${cursor}: ${error instanceof Error ? error.message : String(error,)}`,
        };
      }

      const created = lstatOrNull(cursor,);
      if (created === null || created.isSymbolicLink() || !created.isDirectory()) {
        return { ok: false, error: `refusing non-directory scratch path: ${cursor}`, };
      }

      continue;
    }

    if (st.isSymbolicLink()) {
      return { ok: false, error: `refusing symlink scratch path: ${cursor}`, };
    }

    if (!st.isDirectory()) { return { ok: false, error: `scratch path is not a directory: ${cursor}`, }; }
  }

  const real = resolveReal(dir,);
  if (real === null || !isWithinRoot(rootReal, real,)) {
    return { ok: false, error: `scratch path escapes repo root: ${dir}`, };
  }

  return { ok: true, data: real, };
}

function isManifest(value: unknown,): value is ScratchManifest {
  if (!isRecord(value,)) { return false; }
  return typeof value.runId === "string" &&
    typeof value.repoRoot === "string" &&
    typeof value.worktree === "string" &&
    typeof value.purpose === "string" &&
    typeof value.createdAt === "string" &&
    typeof value.ttlMs === "number" &&
    Number.isFinite(value.ttlMs,) &&
    typeof value.expiresAt === "string" &&
    parseExpiryMs(value.expiresAt,) !== null &&
    typeof value.keep === "boolean" &&
    (value.status === "active" || value.status === "released") &&
    Array.isArray(value.entries,);
}

export function readManifest(runDir: string,): ScratchResult<ScratchManifest> {
  const manifestPath = join(runDir, "manifest.json",);
  const st = lstatOrNull(manifestPath,);
  if (st === null) { return { ok: false, error: "run manifest missing", }; }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { ok: false, error: "run manifest is not a regular file", };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(manifestPath, "utf8",);
  } catch {
    return { ok: false, error: "cannot read run manifest", };
  }

  const parseResult = safeJsonParse<unknown>(raw,);
  if (!parseResult.ok) { return { ok: false, error: "run manifest is not valid JSON", }; }
  const parsed = parseResult.value;

  if (!isManifest(parsed,)) { return { ok: false, error: "run manifest is invalid", }; }
  return { ok: true, data: parsed, };
}

/**
 * Claim a run-scoped scratch directory and write its manifest.
 * @param options - repo root, run id, purpose, owner, TTL, keep flag
 * @returns the created path/id/manifest or a refusal
 */
export function claimScratch(options: ClaimScratchOptions = {},): ScratchResult<ScratchClaim> {
  const rootResult = resolveRoot(options.repoRoot,);
  if (!rootResult.ok) { return rootResult; }
  const repoRoot = rootResult.data;

  const runId = options.runId ?? `run-${Date.now().toString(36,)}-${randomUUID().slice(0, 8,)}`;
  if (!isValidRunId(runId,)) {
    return { ok: false, error: `invalid run id: ${runId}`, };
  }

  const tmpRoot = join(repoRoot, ".tmp",);
  const runsRoot = join(tmpRoot, "runs",);
  const tmpResult = ensureDirWithin(repoRoot, tmpRoot,);
  if (!tmpResult.ok) { return tmpResult; }
  const runsResult = ensureDirWithin(repoRoot, runsRoot,);
  if (!runsResult.ok) { return runsResult; }

  const runDir = join(runsRoot, runId,);
  if (!isWithinRoot(resolve(repoRoot,), resolve(runDir,),)) {
    return { ok: false, error: `run path escapes scratch root: ${runId}`, };
  }

  if (lstatOrNull(runDir,) !== null) {
    return { ok: false, error: `scratch run already exists: ${runId}`, };
  }

  const ttlMs = options.ttlMs ?? DEFAULT_SCRATCH_TTL_MS;
  if (!Number.isInteger(ttlMs,) || ttlMs <= 0) {
    return { ok: false, error: `ttlMs must be a positive integer`, };
  }

  try {
    fs.mkdirSync(runDir,);
  } catch (error: unknown) {
    return {
      ok: false,
      error: `cannot create scratch run: ${error instanceof Error ? error.message : String(error,)}`,
    };
  }

  const createdStat = lstatOrNull(runDir,);
  if (createdStat === null || createdStat.isSymbolicLink() || !createdStat.isDirectory()) {
    return { ok: false, error: `scratch run path is not a directory: ${runDir}`, };
  }

  const now = options.now ?? new Date();
  const owner = options.owner ?? process.env.LOLO_SCRATCH_OWNER ?? process.env.USER ?? process.env.USERNAME;
  const manifest: ScratchManifest = {
    schemaVersion: 1,
    runId,
    repoRoot,
    worktree: options.worktree ?? repoRoot,
    ...(owner === undefined || owner === "" ? {} : { owner, }),
    purpose: options.purpose?.trim() || "unspecified",
    createdAt: now.toISOString(),
    ttlMs,
    expiresAt: toDate(now.getTime() + ttlMs,).toISOString(),
    keep: options.keep === true,
    status: "active",
    entries: [],
  };

  const manifestPath = join(runDir, "manifest.json",);
  try {
    const serialized = safeJsonStringify(manifest, 2,);
    if (!serialized.ok) { throw serialized.error; }
    fs.writeFileSync(manifestPath, `${serialized.value}\n`, { encoding: "utf8", flag: "wx", },);
  } catch (error: unknown) {
    try {
      fs.rmdirSync(runDir,);
    } catch {
      // best-effort cleanup of the empty run dir
    }

    return {
      ok: false,
      error: `cannot write scratch manifest: ${error instanceof Error ? error.message : String(error,)}`,
    };
  }

  return { ok: true, data: { runId, path: runDir, manifestPath, manifest, }, };
}

/**
 * List manifests under `.tmp/runs/` without following symlinks.
 * @param options - repo root and clock override
 * @returns run summaries or a refusal for an unsafe `.tmp` layout
 */
export function listScratch(
  options: { repoRoot?: string; now?: Date } = {},
): ScratchResult<ScratchRunSummary[]> {
  const rootResult = resolveRoot(options.repoRoot,);
  if (!rootResult.ok) { return rootResult; }
  const repoRoot = rootResult.data;
  const tmpRoot = join(repoRoot, ".tmp",);
  const tmpStat = lstatOrNull(tmpRoot,);
  if (tmpStat === null) { return { ok: true, data: [], }; }
  if (tmpStat.isSymbolicLink()) { return { ok: false, error: `refusing symlink scratch root: ${tmpRoot}`, }; }
  if (!tmpStat.isDirectory()) { return { ok: false, error: `.tmp is not a directory: ${tmpRoot}`, }; }

  const runsRoot = join(tmpRoot, "runs",);
  const runsStat = lstatOrNull(runsRoot,);
  if (runsStat === null) { return { ok: true, data: [], }; }
  if (runsStat.isSymbolicLink()) {
    return { ok: false, error: `refusing symlink runs root: ${runsRoot}`, };
  }

  if (!runsStat.isDirectory()) { return { ok: false, error: `.tmp/runs is not a directory`, }; }

  const nowMs = (options.now ?? new Date()).getTime();
  let children: string[] = [];
  try {
    children = fs.readdirSync(runsRoot,);
  } catch (error: unknown) {
    return {
      ok: false,
      error: `cannot read runs root: ${error instanceof Error ? error.message : String(error,)}`,
    };
  }

  const summaries: ScratchRunSummary[] = [];
  for (const runId of children.sort()) {
    const runDir = join(runsRoot, runId,);
    const st = lstatOrNull(runDir,);
    if (st === null) { continue; }
    if (st.isSymbolicLink()) {
      summaries.push({
        runId,
        path: runDir,
        manifest: null,
        status: "invalid",
        keep: false,
        expired: false,
        error: "symlink run directory",
      },);

      continue;
    }

    if (!st.isDirectory()) {
      summaries.push({
        runId,
        path: runDir,
        manifest: null,
        status: "invalid",
        keep: false,
        expired: false,
        error: "run entry is not a directory",
      },);

      continue;
    }

    const manifestResult = readManifest(runDir,);
    if (!manifestResult.ok) {
      summaries.push({
        runId,
        path: runDir,
        manifest: null,
        status: "invalid",
        keep: false,
        expired: false,
        error: manifestResult.error,
      },);

      continue;
    }

    const manifest = manifestResult.data;
    summaries.push({
      runId,
      path: runDir,
      manifest,
      status: manifest.status,
      keep: manifest.keep,
      expired: nowMs >= (parseExpiryMs(manifest.expiresAt,) ?? Number.POSITIVE_INFINITY),
      expiresAt: manifest.expiresAt,
    },);
  }

  return { ok: true, data: summaries, };
}

/**
 * Mark a claimed run released (TTL still gates prune deletion).
 * @param options - repo root, run id, optional keep override and clock
 * @returns the updated manifest
 */
export function releaseScratch(
  options: { repoRoot?: string; runId: string; keep?: boolean; now?: Date },
): ScratchResult<{ runId: string; path: string; manifest: ScratchManifest }> {
  if (!isValidRunId(options.runId,)) {
    return { ok: false, error: `invalid run id: ${options.runId}`, };
  }

  const rootResult = resolveRoot(options.repoRoot,);
  if (!rootResult.ok) { return rootResult; }
  const repoRoot = rootResult.data;
  const tmpRoot = join(repoRoot, ".tmp",);
  const runsRoot = join(tmpRoot, "runs",);
  for (const dir of [tmpRoot, runsRoot,]) {
    const st = lstatOrNull(dir,);
    if (st === null) { return { ok: false, error: `scratch run not found: ${options.runId}`, }; }
    if (st.isSymbolicLink()) { return { ok: false, error: `refusing symlink scratch path: ${dir}`, }; }
    if (!st.isDirectory()) { return { ok: false, error: `not a directory: ${dir}`, }; }
  }

  const runDir = join(runsRoot, options.runId,);
  if (!isWithinRoot(resolve(tmpRoot,), resolve(runDir,),)) {
    return { ok: false, error: `run path escapes scratch root: ${options.runId}`, };
  }

  const runStat = lstatOrNull(runDir,);
  if (runStat === null) { return { ok: false, error: `scratch run not found: ${options.runId}`, }; }
  if (runStat.isSymbolicLink()) { return { ok: false, error: `refusing symlink run directory: ${runDir}`, }; }
  if (!runStat.isDirectory()) { return { ok: false, error: `scratch run is not a directory: ${runDir}`, }; }

  const manifestResult = readManifest(runDir,);
  if (!manifestResult.ok) { return manifestResult; }
  const manifest = {
    ...manifestResult.data,
    status: "released" as const,
    releasedAt: (options.now ?? new Date()).toISOString(),
    ...(options.keep === undefined ? {} : { keep: options.keep, }),
  };

  const manifestPath = join(runDir, "manifest.json",);
  try {
    const serialized = safeJsonStringify(manifest, 2,);
    if (!serialized.ok) { throw serialized.error; }
    fs.writeFileSync(manifestPath, `${serialized.value}\n`, "utf8",);
  } catch (error: unknown) {
    return {
      ok: false,
      error: `cannot write scratch manifest: ${error instanceof Error ? error.message : String(error,)}`,
    };
  }

  return { ok: true, data: { runId: options.runId, path: runDir, manifest, }, };
}
