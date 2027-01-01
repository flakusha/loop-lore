// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scratch manifest/result types plus the pure prune classifier and name policy.
 * No filesystem access lives here; callers gather facts and classify.
 *
 * @module scratch-types
 */

import { basename, } from "node:path";

/** Default TTL for a claimed scratch run (24 hours). */
export const DEFAULT_SCRATCH_TTL_MS = 24 * 60 * 60 * 1000;
/** Entries modified inside this window are treated as recent and preserved. */
export const DEFAULT_RECENT_MS = 7 * 24 * 60 * 60 * 1000;

/** Manifest stored at `.tmp/runs/<runId>/manifest.json`. */
export interface ScratchManifest {
  schemaVersion: 1;
  runId: string;
  repoRoot: string;
  worktree: string;
  owner?: string;
  purpose: string;
  createdAt: string;
  ttlMs: number;
  expiresAt: string;
  keep: boolean;
  status: "active" | "released";
  releasedAt?: string;
  entries: string[];
}

/** Options accepted by {@link claimScratch}. */
export interface ClaimScratchOptions {
  repoRoot?: string;
  runId?: string;
  purpose?: string;
  owner?: string;
  ttlMs?: number;
  keep?: boolean;
  worktree?: string;
  now?: Date;
}

/** Result of a successful claim. */
export interface ScratchClaim {
  runId: string;
  path: string;
  manifestPath: string;
  manifest: ScratchManifest;
}

/** Loaded manifest summary for one scratch run. */
export interface ScratchRunSummary {
  runId: string;
  path: string;
  manifest: ScratchManifest | null;
  status: "active" | "released" | "invalid";
  keep: boolean;
  expired: boolean;
  expiresAt?: string;
  error?: string;
}

/** Pure classification result. */
export type ScratchClassification = "safe" | "needs-review" | "preserve";

/** One classified prune candidate. */
export interface ScratchPruneEntry {
  name: string;
  path: string;
  kind: "file" | "directory" | "symlink" | "run";
  classification: ScratchClassification;
  reason: string;
  bytes: number;
  files: number;
  symlinks: number;
}

/** Aggregate per-classification totals. */
export interface ScratchClassificationSummary {
  count: number;
  bytes: number;
  files: number;
  symlinks: number;
}

/** Result of {@link pruneScratch}. */
export interface ScratchPruneResult {
  repoRoot: string;
  tmpRoot: string;
  dryRun: boolean;
  applied: boolean;
  entries: ScratchPruneEntry[];
  summary: Record<ScratchClassification, ScratchClassificationSummary>;
  deleted: string[];
  errors: string[];
}

/** Options for {@link pruneScratch}. */
export interface PruneScratchOptions {
  repoRoot?: string;
  yes?: boolean;
  recentMs?: number;
  now?: Date;
}

/** Result union shared with the CLI layer. */
export type ScratchResult<T,> = { ok: true; data: T } | { ok: false; error: string };

/** Pure facts consumed by {@link classifyScratchCandidate}. */
export interface ScratchCandidateFacts {
  name: string;
  kind: "file" | "directory" | "symlink" | "run";
  hasSymlink?: boolean;
  preservedName?: string;
  hasGitCheckout?: boolean;
  activeWorktreeOrLane?: boolean;
  recent?: boolean;
  cited?: boolean;
  hasSecret?: boolean;
  run?: {
    hasManifest: boolean;
    status?: string;
    keep?: boolean;
    expired?: boolean;
  };
}

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const PRESERVE_NAMES: Record<string, true> = {
  research: true,
  intercom: true,
  source: true,
  "pyre-upstream-1217": true,
  "kirie-src": true,
  giwt: true,
  runs: true,
};

const PRESERVE_PREFIXES = ["startup-doctor-",];

const SAFE_DIR_RE = new RegExp(
  "^(?:" + [
    "dockersim.*",
    "rev-head",
    "rev-base",
    "rev-gen",
    "rev2",
    "rev6-extract",
    "r5-branch",
    "r5-head",
    "omni-branch",
    "lane-cache",
    "gate-tmp",
    "finalize-tmp.*",
    "docs-dist-cache",
    "review-targets",
    "rustdoc-target",
    "tmp",
    "alt-tmp",
    "plan-drafts-scratch",
    "ll-login-.*",
    "ll-session-token-.*",
    "jscpd.*",
    "fe-eyeball.*",
    "frontend-audit-.*",
    "frontend-concurrency-.*",
    "triage-.*",
    "inv-.*",
    "audits-.*",
    "review-a",
    "review-negative",
    "review-negative-target",
    "review-gen-.*",
    "final-fixes-.*",
    "fu1228a-rebase",
    "loop-lore-1205-tests",
    "scratch.*",
    "g1b",
    "gap-filing-.*",
    "glb-dispatch-tests",
    "glb-persistence-tests",
    "harness-.*",
    "run-.*",
    "dbindex",
    "two-instance-harness",
    "__pycache__",
    "casts",
    "cov",
    "coverage",
    ".*cache.*",
  ].join("|",) + ")$",
  "i",
);

const SAFE_FILE_RE = /\.(?:py|ts|sh|mjs|js|pl|txt|log|out|err|diff|patch|json|md|tmp|part)$/i;
const SAFE_FILE_EXTRA_RE = /(?:\.bak-annex|^eslint\.cache)$/i;
const SECRET_NAME_RE =
  /^(?:\.env(?:\..*)?|session\.token|api[-_]?key(?:\..*)?|id_(?:rsa|ed25519)(?:\.pub)?)$|(?:^|[-_.])(?:tokens?|secrets?|credentials?|passwords?)(?:[-_.]|$)/i;

/**
 * True when `name` is a safe single path segment for a scratch run id.
 * Rejects slashes, traversal segments, hidden/dot-only names and NUL bytes.
 * @param runId - candidate run id
 * @returns whether the id is allowed
 */
export function isValidRunId(runId: string,): boolean {
  return RUN_ID_RE.test(runId,) && !runId.includes("..",) && !runId.includes("/",) &&
    !runId.includes("\\",) && !runId.includes("\0",);
}

/**
 * Pure secret-bearing name check (`.env*`, tokens/secrets/credentials).
 * @param name - file or directory basename
 * @returns true when the name looks secret-bearing
 */
export function isSecretName(name: string,): boolean {
  return SECRET_NAME_RE.test(name,);
}

/**
 * Pure safe-delete name check for known scratch dirs and loose scratch files.
 * @param name - candidate name relative to `.tmp` (top-level entry or run child)
 * @param kind - candidate kind
 * @returns true when the name matches the documented safe manifest
 */
export function matchesSafeScratchName(
  name: string,
  kind: "file" | "directory" | "symlink" | "run",
): boolean {
  if (kind === "run" || kind === "symlink") { return false; }
  const leaf = basename(name,);
  if (kind === "directory") { return SAFE_DIR_RE.test(leaf,); }
  return SAFE_FILE_RE.test(leaf,) || SAFE_FILE_EXTRA_RE.test(leaf,);
}

export function isPreservedTopLevelName(name: string,): boolean {
  if (PRESERVE_NAMES[name] === true) { return true; }
  if (PRESERVE_PREFIXES.some((prefix,) => name.startsWith(prefix,))) { return true; }
  return /^check-report(?:\.|$)/.test(name,);
}

/**
 * Pure prune classifier. No filesystem access: callers collect facts and the
 * result is deterministic for the same facts.
 * @param facts - candidate facts gathered without following symlinks
 * @returns classification plus a human-readable reason
 */
export function classifyScratchCandidate(
  facts: ScratchCandidateFacts,
): { classification: ScratchClassification; reason: string } {
  if (facts.kind === "run") {
    const run = facts.run;
    if (run === undefined || !run.hasManifest) {
      return { classification: "needs-review", reason: "run manifest missing or invalid", };
    }

    if (run.keep === true) { return { classification: "preserve", reason: "keep marker", }; }
    if (run.status === "active") { return { classification: "preserve", reason: "active run", }; }
    if (run.status !== "released") {
      return { classification: "needs-review", reason: "unknown run status", };
    }

    if (facts.hasSymlink === true) { return { classification: "preserve", reason: "symlink", }; }
    if (facts.hasSecret === true) { return { classification: "needs-review", reason: "secret-bearing", }; }
    if (facts.hasGitCheckout === true) { return { classification: "preserve", reason: ".git checkout", }; }
    if (facts.activeWorktreeOrLane === true) {
      return { classification: "preserve", reason: "active worktree/lane", };
    }

    if (facts.recent === true) { return { classification: "preserve", reason: "recent mtime", }; }
    if (facts.cited === true) { return { classification: "preserve", reason: "cited evidence", }; }
    if (run.expired !== true) { return { classification: "preserve", reason: "ttl active", }; }
    return { classification: "safe", reason: "released expired run", };
  }

  if (facts.kind === "symlink" || facts.hasSymlink === true) {
    return { classification: "preserve", reason: "symlink", };
  }

  if (facts.preservedName !== undefined) {
    return { classification: "preserve", reason: facts.preservedName, };
  }

  if (facts.hasGitCheckout === true) { return { classification: "preserve", reason: ".git checkout", }; }
  if (facts.hasSecret === true) { return { classification: "needs-review", reason: "secret-bearing", }; }
  if (facts.activeWorktreeOrLane === true) {
    return { classification: "preserve", reason: "active worktree/lane", };
  }

  if (facts.recent === true) { return { classification: "preserve", reason: "recent mtime", }; }
  if (facts.cited === true) { return { classification: "preserve", reason: "cited evidence", }; }
  if (matchesSafeScratchName(facts.name, facts.kind,)) {
    return { classification: "safe", reason: "known scratch pattern", };
  }

  return { classification: "needs-review", reason: "unclassified", };
}
