// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 300

/**
 * Run-scoped scratch lifecycle under `.tmp/runs/<runId>/` plus a reference-aware
 * prune janitor for `.tmp`. Everything is repo-root-confined, never follows
 * symlinks for traversal or deletion, and classifies candidates before any
 * deletion (`--yes` opt-in; dry-run is the default).
 *
 * @module scratch
 */

import fs from "node:fs";
import { basename, join, } from "node:path";
import { parseExpiryMs, } from "../utils/date";
import { resolveReal, } from "../utils/realpath-within";
import {
  collectActiveNames,
  collectCheckReportTargets,
  collectCitationTokens,
  inspectEntry,
  isWithinRoot,
  lstatOrNull,
  safeDelete,
} from "./scratch-inspect";
import { readManifest, resolveRoot, } from "./scratch-manifest";
import {
  classifyScratchCandidate,
  DEFAULT_RECENT_MS,
  isPreservedTopLevelName,
  isSecretName,
  type PruneScratchOptions,
  type ScratchCandidateFacts,
  type ScratchClassification,
  type ScratchClassificationSummary,
  type ScratchPruneEntry,
  type ScratchPruneResult,
  type ScratchResult,
} from "./scratch-types";

export { claimScratch, listScratch, releaseScratch, } from "./scratch-manifest";
export {
  classifyScratchCandidate,
  DEFAULT_RECENT_MS,
  DEFAULT_SCRATCH_TTL_MS,
  isSecretName,
  isValidRunId,
  matchesSafeScratchName,
} from "./scratch-types";
export type {
  ClaimScratchOptions,
  PruneScratchOptions,
  ScratchCandidateFacts,
  ScratchClaim,
  ScratchClassification,
  ScratchClassificationSummary,
  ScratchManifest,
  ScratchPruneEntry,
  ScratchPruneResult,
  ScratchResult,
  ScratchRunSummary,
} from "./scratch-types";

function emptySummary(): Record<ScratchClassification, ScratchClassificationSummary> {
  return {
    safe: { count: 0, bytes: 0, files: 0, symlinks: 0, },
    "needs-review": { count: 0, bytes: 0, files: 0, symlinks: 0, },
    preserve: { count: 0, bytes: 0, files: 0, symlinks: 0, },
  };
}

function classifyRunDir(
  runDir: string,
  name: string,
  nowMs: number,
  recentMs: number,
  activeNames: Set<string>,
  citationTokens: Set<string>,
): ScratchPruneEntry {
  const stats = inspectEntry(runDir, basename(runDir,),);
  const manifestResult = readManifest(runDir,);
  const runId = basename(runDir,);
  const facts: ScratchCandidateFacts = {
    name,
    kind: "run",
    hasSymlink: stats.symlinks > 0,
    hasGitCheckout: stats.hasGitCheckout,
    hasSecret: stats.hasSecret,
    recent: stats.maxMtimeMs >= nowMs - recentMs,
    cited: citationTokens.has(runId,),
    activeWorktreeOrLane: activeNames.has(runId,),
    run: manifestResult.ok
      ? {
        hasManifest: true,
        status: manifestResult.data.status,
        keep: manifestResult.data.keep,
        expired: nowMs >= (parseExpiryMs(manifestResult.data.expiresAt,) ?? Number.POSITIVE_INFINITY),
      }
      : { hasManifest: false, },
  };

  const classified = classifyScratchCandidate(facts,);
  return {
    name,
    path: runDir,
    kind: "run",
    classification: classified.classification,
    reason: classified.reason,
    bytes: stats.bytes,
    files: stats.files,
    symlinks: stats.symlinks,
  };
}

/**
 * Classify `.tmp` scratch entries and optionally delete safe ones (`yes`).
 * Dry-run is the default. Symlinks are never followed; preserved, active and
 * secret-bearing entries are never deleted.
 * @param options - repo root, delete confirmation, recent-mtime window and clock
 * @returns classification output plus deleted names/errors
 */
export function pruneScratch(options: PruneScratchOptions = {},): ScratchResult<ScratchPruneResult> {
  const rootResult = resolveRoot(options.repoRoot,);
  if (!rootResult.ok) { return rootResult; }
  const repoRoot = rootResult.data;
  const tmpRoot = join(repoRoot, ".tmp",);
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const recentMs = options.recentMs ?? DEFAULT_RECENT_MS;
  const apply = options.yes === true;
  const result: ScratchPruneResult = {
    repoRoot,
    tmpRoot,
    dryRun: !apply,
    applied: false,
    entries: [],
    summary: emptySummary(),
    deleted: [],
    errors: [],
  };

  const tmpStat = lstatOrNull(tmpRoot,);
  if (tmpStat === null) { return { ok: true, data: result, }; }
  if (tmpStat.isSymbolicLink()) {
    return { ok: false, error: `refusing symlink scratch root: ${tmpRoot}`, };
  }

  if (!tmpStat.isDirectory()) { return { ok: false, error: `.tmp is not a directory: ${tmpRoot}`, }; }
  const rootReal = fs.realpathSync(repoRoot,);
  const tmpReal = resolveReal(tmpRoot,);
  if (tmpReal === null || !isWithinRoot(rootReal, tmpReal,)) {
    return { ok: false, error: `scratch root escapes repo root: ${tmpRoot}`, };
  }

  const citationTokens = collectCitationTokens(tmpRoot,);
  const activeNames = collectActiveNames(repoRoot, tmpRoot, nowMs, recentMs,);
  const checkReportTargets = collectCheckReportTargets(tmpRoot,);

  let children: string[] = [];
  try {
    children = fs.readdirSync(tmpRoot,);
  } catch (error: unknown) {
    return {
      ok: false,
      error: `cannot read scratch root: ${error instanceof Error ? error.message : String(error,)}`,
    };
  }

  for (const name of children.sort()) {
    const entryPath = join(tmpRoot, name,);
    if (name === "runs") {
      const runsStat = lstatOrNull(entryPath,);
      if (runsStat === null) { continue; }
      if (runsStat.isSymbolicLink()) {
        const stats = inspectEntry(entryPath, name,);
        const classified = classifyScratchCandidate({ name, kind: "symlink", hasSymlink: true, },);
        result.entries.push({
          name,
          path: entryPath,
          kind: "symlink",
          classification: classified.classification,
          reason: classified.reason,
          bytes: stats.bytes,
          files: stats.files,
          symlinks: stats.symlinks,
        },);

        continue;
      }

      if (!runsStat.isDirectory()) {
        const stats = inspectEntry(entryPath, name,);
        const classified = classifyScratchCandidate({
          name,
          kind: "file",
          preservedName: "scratch runs root",
        },);

        result.entries.push({
          name,
          path: entryPath,
          kind: "file",
          classification: classified.classification,
          reason: classified.reason,
          bytes: stats.bytes,
          files: stats.files,
          symlinks: stats.symlinks,
        },);

        continue;
      }

      let runChildren: string[] = [];
      try {
        runChildren = fs.readdirSync(entryPath,);
      } catch {
        runChildren = [];
      }

      for (const runId of runChildren.sort()) {
        const runPath = join(entryPath, runId,);
        const runStat = lstatOrNull(runPath,);
        if (runStat === null) { continue; }
        if (runStat.isSymbolicLink()) {
          const stats = inspectEntry(runPath, runId,);
          const classified = classifyScratchCandidate({
            name: `runs/${runId}`,
            kind: "symlink",
            hasSymlink: true,
          },);

          result.entries.push({
            name: `runs/${runId}`,
            path: runPath,
            kind: "symlink",
            classification: classified.classification,
            reason: classified.reason,
            bytes: stats.bytes,
            files: stats.files,
            symlinks: stats.symlinks,
          },);

          continue;
        }

        if (!runStat.isDirectory()) {
          const stats = inspectEntry(runPath, runId,);
          const classified = classifyScratchCandidate({
            name: `runs/${runId}`,
            kind: "run",
            hasSecret: stats.hasSecret,
            run: { hasManifest: false, },
          },);

          result.entries.push({
            name: `runs/${runId}`,
            path: runPath,
            kind: "run",
            classification: classified.classification,
            reason: classified.reason,
            bytes: stats.bytes,
            files: stats.files,
            symlinks: stats.symlinks,
          },);

          continue;
        }

        result.entries.push(
          classifyRunDir(runPath, `runs/${runId}`, nowMs, recentMs, activeNames, citationTokens,),
        );
      }

      continue;
    }

    const st = lstatOrNull(entryPath,);
    if (st === null) { continue; }
    const kind = st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "directory" : "file";
    const stats = inspectEntry(entryPath, name,);
    const preservedReason = isPreservedTopLevelName(name,)
      ? "preserved path"
      : checkReportTargets.has(name,)
      ? "check-report target"
      : undefined;

    const facts: ScratchCandidateFacts = {
      name,
      kind,
      hasSymlink: kind === "symlink" || stats.symlinks > 0,
      ...(preservedReason === undefined ? {} : { preservedName: preservedReason, }),
      hasGitCheckout: stats.hasGitCheckout,
      hasSecret: stats.hasSecret || isSecretName(name,),
      activeWorktreeOrLane: activeNames.has(name,),
      recent: stats.maxMtimeMs >= nowMs - recentMs,
      cited: citationTokens.has(name,),
    };

    const classified = classifyScratchCandidate(facts,);
    result.entries.push({
      name,
      path: entryPath,
      kind,
      classification: classified.classification,
      reason: classified.reason,
      bytes: stats.bytes,
      files: stats.files,
      symlinks: stats.symlinks,
    },);
  }

  for (const entry of result.entries) {
    const summary = result.summary[entry.classification];
    summary.count += 1;
    summary.bytes += entry.bytes;
    summary.files += entry.files;
    summary.symlinks += entry.symlinks;
  }

  if (!apply) { return { ok: true, data: result, }; }

  for (const entry of result.entries) {
    if (entry.classification !== "safe") { continue; }
    if (safeDelete(entry.path, tmpRoot, result.errors,)) {
      result.deleted.push(entry.name,);
    }
  }

  result.applied = true;
  return { ok: true, data: result, };
}
