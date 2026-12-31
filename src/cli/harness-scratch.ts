// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Local `lolo harness scratch` command wrappers and compact text rendering.
 * No server/token/network: all work stays under the repo-root `.tmp/runs`.
 */

import type {
  ScratchClaim,
  ScratchManifest,
  ScratchPruneEntry,
  ScratchPruneResult,
  ScratchRunSummary,
} from "../harness/scratch";
import {
  claimScratch,
  listScratch,
  pruneScratch,
  releaseScratch,
} from "../harness/scratch";
import type { HeadlessResult, } from "./headless";

/** Human renderer kind for the scratch subcommands. */
export type HarnessScratchHumanKind = "claim" | "list" | "release" | "prune";

/** Options for `harness scratch claim`. */
export interface HarnessScratchClaimOptions {
  repoRoot?: string;
  runId?: string;
  purpose?: string;
  owner?: string;
  ttlMs?: string;
  keep?: boolean;
}

/** Options for `harness scratch prune`. */
export interface HarnessScratchPruneOptions {
  repoRoot?: string;
  yes?: boolean;
  recentMs?: string;
}

/**
 * Claim a run-scoped scratch manifest.
 * @param options - CLI-level claim flags (ttlMs string parsed here)
 * @returns claim payload or validation error
 */
export function harnessScratchClaim(
  options: HarnessScratchClaimOptions = {},
): HeadlessResult<ScratchClaim> {
  let ttlMs: number | undefined;
  if (options.ttlMs !== undefined) {
    const parsed = Number(options.ttlMs,);
    if (!Number.isInteger(parsed,) || parsed <= 0) {
      return { ok: false, error: "--ttl-ms must be a positive integer", };
    }

    ttlMs = parsed;
  }

  return claimScratch({
    repoRoot: options.repoRoot,
    runId: options.runId,
    purpose: options.purpose,
    owner: options.owner,
    ttlMs,
    keep: options.keep === true,
  },);
}

/**
 * List scratch run manifests.
 * @param options - repo root override
 * @returns run summaries
 */
export function harnessScratchList(
  options: { repoRoot?: string } = {},
): HeadlessResult<ScratchRunSummary[]> {
  return listScratch({ repoRoot: options.repoRoot, },);
}

/**
 * Release a claimed scratch run so TTL can reclaim it.
 * @param options - repo root override and run id
 * @returns updated run manifest
 */
export function harnessScratchRelease(
  options: { repoRoot?: string; runId: string },
): HeadlessResult<{ runId: string; path: string; manifest: ScratchManifest }> {
  return releaseScratch({ repoRoot: options.repoRoot, runId: options.runId, },);
}

/**
 * Classify scratch entries and optionally delete safe ones.
 * @param options - repo root, `--yes` confirmation, recent-mtime window
 * @returns prune result or validation error
 */
export function harnessScratchPrune(
  options: HarnessScratchPruneOptions = {},
): HeadlessResult<ScratchPruneResult> {
  let recentMs: number | undefined;
  if (options.recentMs !== undefined) {
    const parsed = Number(options.recentMs,);
    if (!Number.isInteger(parsed,) || parsed < 0) {
      return { ok: false, error: "--recent-ms must be a non-negative integer", };
    }

    recentMs = parsed;
  }

  return pruneScratch({
    repoRoot: options.repoRoot,
    yes: options.yes === true,
    recentMs,
  },);
}

function summaryLine(
  label: string,
  summary: { count: number; bytes: number; files: number; symlinks: number },
): string {
  const symlinks = summary.symlinks > 0 ? `, ${summary.symlinks} symlinks` : "";
  return `${label} ${summary.count} (${summary.bytes} B, ${summary.files} files${symlinks})`;
}

function entryLine(entry: ScratchPruneEntry,): string {
  const symlinks = entry.symlinks > 0 ? `, ${entry.symlinks} symlinks` : "";
  return `${entry.classification}: ${entry.name} (${entry.bytes} B, ${entry.files} files${symlinks}) - ${entry.reason}`;
}

/**
 * Compact text renderer for scratch command payloads (`--json` bypasses it).
 * @param kind - which scratch subcommand produced the payload
 * @param data - command data
 * @returns newline-joined compact text
 */
export function formatHarnessScratchHuman(
  kind: HarnessScratchHumanKind,
  data: unknown,
): string {
  if (kind === "claim") {
    const claim = data as ScratchClaim;
    const keep = claim.manifest.keep ? ", keep" : "";
    return `claimed ${claim.runId} at ${claim.path} (expires ${claim.manifest.expiresAt}${keep})`;
  }

  if (kind === "release") {
    const released = data as { runId: string; path: string };
    return `released ${released.runId} at ${released.path}`;
  }

  if (kind === "list") {
    const runs = Array.isArray(data,) ? data as ScratchRunSummary[] : [];
    if (runs.length === 0) { return "no scratch runs"; }
    return runs.map((run,) => {
      const flags = [
        run.status,
        run.expired ? "expired" : "ttl-active",
        ...(run.keep ? ["keep",] : []),
      ].join(",",);

      const error = run.error === undefined ? "" : ` - ${run.error}`;
      return `${run.runId}\t${flags}\t${run.expiresAt ?? "-"}\t${run.path}${error}`;
    },).join("\n",);
  }

  const result = data as ScratchPruneResult;
  const lines = [
    `prune ${result.dryRun ? "(dry-run)" : "(applied)"}: ${
      [
        summaryLine("safe", result.summary.safe,),
        summaryLine("needs-review", result.summary["needs-review"],),
        summaryLine("preserve", result.summary.preserve,),
      ].join(",",)
    }`,
  ];

  for (const entry of result.entries) { lines.push(entryLine(entry,),); }
  if (result.deleted.length > 0) {
    lines.push(`deleted ${result.deleted.length}: ${result.deleted.join(", ",)}`,);
  }

  for (const error of result.errors) { lines.push(`error: ${error}`,); }
  if (result.dryRun && result.summary.safe.count > 0) {
    lines.push("hint: rerun with --yes to delete safe entries",);
  }

  return lines.join("\n",);
}
