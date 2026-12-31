// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Typed read-only worktree/finalize/ledger status + preflight shapes.
 * Shared by the readers, the pure derivation helpers and the route plugin.
 */

/** Overall worktree readiness state, ordered by refusal priority. */
export type WorktreeState =
  | "ready"
  | "dirty"
  | "behind"
  | "rebase-in-progress"
  | "active-finalize"
  | "slot-busy"
  | "gpg-cold"
  | "branch-in-use"
  | "unknown";

/** Refusal-priority order used by state derivation and preflight. */
export const STATE_PRIORITY: readonly WorktreeState[] = [
  "unknown",
  "rebase-in-progress",
  "active-finalize",
  "dirty",
  "slot-busy",
  "gpg-cold",
  "behind",
  "branch-in-use",
];

export interface GpgWarmth {
  state: "warm" | "cold" | "unknown" | "skipped";
  reason?: string;
}

export interface DirtyCounts {
  staged: number;
  unstaged: number;
  untracked: number;
  total: number;
}

export interface AdmissionOccupancy {
  inUse: number;
  ceiling: number | null;
  busy: boolean;
}

export interface CheckSlotOccupancy {
  occupied: number;
  capacity: number;
  busy: boolean;
}

export interface AgentWorktreeOccupancy {
  active: number;
  max: number;
  busy: boolean;
}

export interface SlotOccupancy {
  admission: AdmissionOccupancy;
  checkSlots: CheckSlotOccupancy;
  agentWorktrees: AgentWorktreeOccupancy;
  busy: boolean;
}

export interface LedgerRecency {
  present: boolean;
  recent: boolean;
  lastAt: string | null;
  lastSeq: number | null;
  lastCmd: string | null;
  lastState: string | null;
}

/** One active (or queued) lifecycle run observed via lock, queue or ledger. */
export interface ActiveRunInfo {
  pid: number | null;
  run: string | null;
  branch: string | null;
  queued: number;
  held: boolean;
}

export interface CheckReportSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  advisory: number;
  durationMs: number | null;
}

export interface CheckReportDigest {
  pointer: string;
  generatedAt: string | null;
  passed: boolean | null;
  exitCode: number | null;
  runId: string | null;
  branch: string | null;
  gitHead: string | null;
  summary: CheckReportSummary | null;
}

export interface WorktreeStatus {
  name: string;
  path: string;
  branch: string | null;
  base: string;
  state: WorktreeState;
  blockers: WorktreeState[];
  clean: boolean;
  dirty: DirtyCounts;
  ahead: number | null;
  behind: number | null;
  rebaseInProgress: boolean;
  activeFinalize: ActiveRunInfo | null;
  activeCheck: ActiveRunInfo | null;
  ledger: LedgerRecency;
  lastCheck: CheckReportDigest | null;
  nextAction: string;
  error?: string;
}

export interface WorktreeStatusReport {
  repoRoot: string;
  base: string;
  generatedAt: string;
  gpg: GpgWarmth;
  slots: SlotOccupancy;
  activeFinalize: ActiveRunInfo | null;
  activeCheck: ActiveRunInfo | null;
  worktrees: WorktreeStatus[];
  errors: string[];
}

export type PreflightAction = "finalize" | "commit" | "check" | "spawn";

export interface PreflightBlocker {
  state: WorktreeState;
  message: string;
}

export interface PreflightTarget {
  kind: "worktree";
  name: string;
  branch: string | null;
  path: string;
}

export interface SpawnPreflightTarget {
  kind: "spawn";
  branch: string | null;
  base: string;
}

export interface PreflightResult {
  ok: boolean;
  state: WorktreeState;
  action: PreflightAction;
  target: PreflightTarget | SpawnPreflightTarget;
  blockers: PreflightBlocker[];
  warnings: string[];
  nextAction: string;
}

/** One read-only git command result. */
export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Injectable read-only git runner (`cwd`, args without `git`). */
export type ReadOnlyGit = (cwd: string, args: string[],) => Promise<GitResult>;
